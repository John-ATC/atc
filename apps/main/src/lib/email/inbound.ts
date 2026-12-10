// #890 Phase 1 — inbound persona-address email (docs/design/inbound-persona-email.md).
//
// Resend's `email.received` webhook payload is metadata-only (email_id, from,
// to, subject, attachment list) — the body and the In-Reply-To/References
// headers needed for tenant resolution require a separate Receiving API fetch.
// That fetch is best-effort: if it fails, we still resolve via unique-sender
// fallback and persist the metadata, so no reply is silently dropped.
//
// Tenant resolution (in precedence order):
//   1. "references" — an In-Reply-To/References header token matches an
//      email_log.resend_message_id we sent. Every matched reference must agree
//      on one tenant; the earliest referenced match supplies the contact.
//   2. "sender"     — the from-address matches exactly ONE contacts row across
//      all tenants. Zero or multiple matches → unresolved (a forged sender must
//      never attach mail to another tenant, so ambiguity fails closed).
//   3. "unresolved" — persisted with tenant_id NULL; surfaced on the
//      platform-admin list instead of being dropped.

import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isUuid } from "@/lib/validation/schemas";

// #559 — confirmed 2026-12-10 against Resend's official API reference
// ("Retrieve Received Email": GET /emails/receiving/{id}; "Retrieve Attachment"
// for a received email: GET /emails/receiving/{email_id}/attachments/{id}).
// Request-URL assertions in test/unit/email/inbound.test.ts pin both paths.
const RESEND_RECEIVING_URL = "https://api.resend.com/emails/receiving";
const MAX_REFERENCE_CANDIDATES = 100;
const PROVIDER_ID_RE = /^[A-Za-z0-9_-]+$/;

export interface ReceivedEmailContent {
  text: string | null;
  headers: unknown;
}

export async function fetchReceivedEmail(emailId: string): Promise<ReceivedEmailContent | null> {
  const apiKey = process.env.RESEND_API_KEY;
  // email_id arrives from a signature-verified webhook, but pin the shape
  // anyway so a hostile value can never traverse the URL path.
  if (!apiKey || !PROVIDER_ID_RE.test(emailId)) return null;
  try {
    const res = await fetch(`${RESEND_RECEIVING_URL}/${emailId}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { text?: string | null; headers?: unknown };
    return { text: body.text ?? null, headers: body.headers ?? null };
  } catch {
    return null;
  }
}

export interface ReceivedEmailAttachment {
  filename: string | null;
  content_type: string | null;
  size: number | null;
  download_url: string;
  expires_at: string | null;
}

// #559 — on-demand attachment body access with no blob storage on our side:
// Resend returns a short-lived signed download_url for the attachment bytes.
// Callers own authorization and must scope attachmentId to an inbound row
// they already authorized (see api/admin/inbound-emails/[id]/attachments).
export async function fetchReceivedEmailAttachment(
  emailId: string,
  attachmentId: string,
): Promise<ReceivedEmailAttachment | null> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey || !PROVIDER_ID_RE.test(emailId) || !PROVIDER_ID_RE.test(attachmentId)) return null;
  try {
    const res = await fetch(`${RESEND_RECEIVING_URL}/${emailId}/attachments/${attachmentId}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as Record<string, unknown>;
    const url = typeof body.download_url === "string" ? body.download_url : null;
    if (!url || !URL.canParse(url) || new URL(url).protocol !== "https:") return null;
    return {
      filename: typeof body.filename === "string" ? body.filename : null,
      content_type: typeof body.content_type === "string" ? body.content_type : null,
      size: typeof body.size === "number" ? body.size : null,
      download_url: url,
      expires_at: typeof body.expires_at === "string" ? body.expires_at : null,
    };
  } catch {
    return null;
  }
}

/**
 * Extract candidate Resend message-id tokens from In-Reply-To/References.
 * Tolerates both header shapes (record or array of {name,value}) since the
 * Receiving API response format isn't pinned by a fixture yet. RFC 5322
 * message-ids look like <local@domain>; email_log stores the bare Resend API
 * id, so both the full token and its local part are returned as candidates.
 */
export function extractReferencedMessageIds(headers: unknown): string[] {
  const wanted = new Set(["in-reply-to", "references"]);
  const values: string[] = [];

  if (Array.isArray(headers)) {
    for (const h of headers) {
      const name = (h as { name?: unknown }).name;
      const value = (h as { value?: unknown }).value;
      if (typeof name === "string" && typeof value === "string" && wanted.has(name.toLowerCase())) {
        values.push(value);
      }
    }
  } else if (headers && typeof headers === "object") {
    for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
      if (wanted.has(name.toLowerCase()) && typeof value === "string") values.push(value);
    }
  }

  const ids = new Set<string>();
  for (const value of values) {
    for (const match of value.matchAll(/<([^<>\s]+)>/g)) {
      const token = match[1] as string;
      ids.add(token);
      const at = token.indexOf("@");
      if (at > 0) ids.add(token.slice(0, at));
    }
  }
  return [...ids];
}

// conversation_id (#559): the conversation recorded on the matched outbound
// email_log row (template_variables.conversation_id, written by the persona
// email_customer send), or null when that send carried no linkage.
export type InboundResolution =
  | { method: "references"; tenant_id: string; contact_id: string | null; conversation_id: string | null }
  | { method: "sender"; tenant_id: string; contact_id: string | null }
  | { method: "unresolved" };

type ReferenceRow = {
  resend_message_id: string;
  tenant_id: string;
  contact_id: string | null;
  retry_of: string | null;
  linked_conversation_id: unknown;
};

const REFERENCE_COLUMNS =
  "resend_message_id, tenant_id, contact_id, retry_of, linked_conversation_id:template_variables->>conversation_id";

function linkedConversation(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

export async function resolveInboundTenant(args: {
  db: SupabaseClient;
  referencedIds: string[];
  fromEmail: string;
}): Promise<InboundResolution> {
  const { db, referencedIds, fromEmail } = args;

  if (referencedIds.length > 0) {
    const candidateIds = [...new Set(referencedIds)];
    if (candidateIds.length > MAX_REFERENCE_CANDIDATES) return { method: "unresolved" };

    const { data, error } = await db
      // d091-allow:service-role-tenant DB-unique resend_message_id references bootstrap the tenant before sender fallback
      .from("email_log")
      .select(REFERENCE_COLUMNS)
      .in("resend_message_id", candidateIds)
      .limit(candidateIds.length);
    if (error) throw new Error("email_log reference lookup failed", { cause: error });

    const rows = (data as ReferenceRow[] | null) ?? [];
    if (new Set(rows.map((row) => row.tenant_id)).size > 1) return { method: "unresolved" };

    const rowsByMessageId = new Map(rows.map((row) => [row.resend_message_id, row]));
    for (const candidateId of candidateIds) {
      const row = rowsByMessageId.get(candidateId);
      if (row) {
        let conversationId = linkedConversation(row.linked_conversation_id);
        // A soft-bounce re-send (retry_of set) is sent without template
        // variables, so its linkage lives on the original row — one hop.
        if (conversationId === null && row.retry_of) {
          const { data: original, error: originalErr } = await db
            .from("email_log")
            .select("linked_conversation_id:template_variables->>conversation_id")
            .eq("id", row.retry_of)
            .eq("tenant_id", row.tenant_id)
            .maybeSingle();
          if (originalErr) throw new Error("email_log retry-origin lookup failed", { cause: originalErr });
          conversationId = linkedConversation((original as { linked_conversation_id: unknown } | null)?.linked_conversation_id);
        }
        return {
          method: "references",
          tenant_id: row.tenant_id,
          contact_id: row.contact_id ?? null,
          conversation_id: conversationId,
        };
      }
    }
  }

  // limit(2) is all the ambiguity check needs — 2+ rows means non-unique.
  const { data: contacts, error: contactsErr } = await db
    // Deliberately cross-tenant: the tenant is what this lookup DETERMINES.
    // Read-only, and ambiguity (2+ tenants) fails closed to unresolved so a
    // forged sender can't steer another tenant's mail.
    // d091-allow:service-role-tenant tenant unknown until this resolves it
    .from("contacts")
    .select("id, tenant_id")
    .eq("email", fromEmail)
    .limit(2);
  // A read error is not "no match": fail loud so the webhook 500s and the
  // provider retries, instead of persisting a resolvable reply as unresolved.
  if (contactsErr) throw new Error("contacts sender lookup failed", { cause: contactsErr });
  const rows = (contacts as { id: string; tenant_id: string }[] | null) ?? [];
  if (rows.length === 1) {
    const only = rows[0] as { id: string; tenant_id: string };
    return { method: "sender", tenant_id: only.tenant_id, contact_id: only.id };
  }
  return { method: "unresolved" };
}

// #1728 Phase 2 — CRM timeline attach.
//
// Attach a References-resolved inbound reply to the customer's CRM timeline as
// a role='user' message tagged source='email'. ONLY the "references" path may
// reach here (docs/design "Security notes": the spoofable sender fallback must
// never attach mail to another tenant's CRM — the route enforces that gate).
//
// Idempotency (D-091 #10/#22/#24): the webhook redelivers, and two deliveries
// can race. The message carries the provider's inbound id in source_message_id,
// which has a partial UNIQUE index, so a re-attach raises 23505 and no-ops. The
// two dependent writes (conversation find-or-create, message insert) are
// individually retriable — a create-conversation race at worst leaves a second
// empty conversation for the contact, never a lost or duplicated message.
export type TimelineAttachOutcome =
  | { status: "attached" | "duplicate"; conversation_id: string }
  | { status: "error" };

export async function attachInboundToTimeline(args: {
  db: SupabaseClient;
  tenant_id: string;
  contact_id: string;
  providerMessageId: string;
  subject: string | null;
  text: string | null;
  linkedConversationId: string | null;
}): Promise<TimelineAttachOutcome> {
  const { db, tenant_id, contact_id, providerMessageId, subject, text, linkedConversationId } = args;

  // Two-layer isolation throughout: explicit tenant_id filter under the
  // service-role client, RLS behind it.
  let conversationId: string | null = null;
  if (linkedConversationId !== null) {
    // #559 — the outbound email recorded which conversation it came from:
    // attach there, but only if it still belongs to this tenant AND contact. A
    // malformed, deleted or mismatched linkage never falls back to "most
    // recent" — that guess is exactly how a reply lands in the wrong thread —
    // so it gets a fresh conversation instead.
    if (isUuid(linkedConversationId)) {
      const { data: linked, error: linkedErr } = await db
        .from("conversations")
        .select("id")
        .eq("tenant_id", tenant_id)
        .eq("contact_id", contact_id)
        .eq("id", linkedConversationId)
        .maybeSingle();
      if (linkedErr) return { status: "error" };
      conversationId = (linked as { id: string } | null)?.id ?? null;
    }
  } else {
    // No recorded linkage (sends outside a chat conversation): the contact's
    // most-recent conversation.
    const { data: convRows, error: convErr } = await db
      .from("conversations")
      .select("id")
      .eq("tenant_id", tenant_id)
      .eq("contact_id", contact_id)
      .order("created_at", { ascending: false })
      .limit(1);
    if (convErr) return { status: "error" };
    conversationId = (convRows as { id: string }[] | null)?.[0]?.id ?? null;
  }

  if (!conversationId) {
    // A redelivery whose linkage is unusable would otherwise create another
    // empty conversation on every retry before the message insert hits 23505.
    const { data: prior, error: priorErr } = await db
      .from("messages")
      .select("conversation_id")
      .eq("tenant_id", tenant_id)
      .eq("source_message_id", providerMessageId)
      .maybeSingle();
    if (priorErr) return { status: "error" };
    if (prior) return { status: "duplicate", conversation_id: (prior as { conversation_id: string }).conversation_id };

    const title = subject?.trim() ? subject.trim().slice(0, 200) : "Email reply";
    const { data: created, error: createErr } = await db
      .from("conversations")
      .insert({ tenant_id, contact_id, title, status: "active" })
      .select("id")
      .single();
    if (createErr || !created) return { status: "error" };
    conversationId = (created as { id: string }).id;
  }

  const content = text?.trim() ? text : "(Email reply — body unavailable.)";
  const { error: msgErr } = await db.from("messages").insert({
    tenant_id,
    conversation_id: conversationId,
    role: "user",
    content,
    source: "email",
    source_message_id: providerMessageId,
  });
  if (msgErr) {
    if ((msgErr as { code?: string }).code === "23505") {
      // Already attached by a prior/concurrent delivery. Return where it landed
      // (may differ from conversationId if a sibling delivery created its own).
      const { data: existing } = await db
        .from("messages")
        .select("conversation_id")
        .eq("tenant_id", tenant_id)
        .eq("source_message_id", providerMessageId)
        .maybeSingle();
      const landed = (existing as { conversation_id: string } | null)?.conversation_id ?? conversationId;
      return { status: "duplicate", conversation_id: landed };
    }
    return { status: "error" };
  }
  return { status: "attached", conversation_id: conversationId };
}
