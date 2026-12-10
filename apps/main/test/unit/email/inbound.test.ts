// #890 — inbound persona-email lib: header extraction, tenant resolution,
// best-effort Receiving API fetch.
//
// The resolution tests encode the design's security invariant: References
// matching (spoof-resistant — attacker can't know another tenant's provider
// message ids) takes precedence, and the sender fallback fails closed on any
// ambiguity so a forged From can never attach mail to another tenant.

import { describe, it, expect, vi, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  extractReferencedMessageIds,
  resolveInboundTenant,
  fetchReceivedEmail,
  fetchReceivedEmailAttachment,
  attachInboundToTimeline,
} from "@/lib/email/inbound";

const REFERENCE_COLUMNS =
  "resend_message_id, tenant_id, contact_id, retry_of, linked_conversation_id:template_variables->>conversation_id";

describe("extractReferencedMessageIds", () => {
  it("reads In-Reply-To and References from array-shaped headers, returning full ids and local parts", () => {
    const ids = extractReferencedMessageIds([
      { name: "In-Reply-To", value: "<abc-123@mail.resend.com>" },
      { name: "References", value: "<first@x.com> <second@y.com>" },
      { name: "Subject", value: "<not-a-ref@z.com>" },
    ]);
    expect(ids).toContain("abc-123");
    expect(ids).toContain("abc-123@mail.resend.com");
    expect(ids).toContain("first");
    expect(ids).toContain("second");
    expect(ids).not.toContain("not-a-ref");
  });

  it("reads record-shaped headers case-insensitively", () => {
    const ids = extractReferencedMessageIds({
      "in-reply-to": "<uuid-1@mail.resend.com>",
      REFERENCES: "<uuid-2@mail.resend.com>",
    });
    expect(ids).toContain("uuid-1");
    // Object.entries key matching is lowercased before comparison
    expect(ids).toContain("uuid-2");
  });

  it("returns [] for missing/None/garbage headers", () => {
    expect(extractReferencedMessageIds(null)).toEqual([]);
    expect(extractReferencedMessageIds(undefined)).toEqual([]);
    expect(extractReferencedMessageIds("References: <x@y>")).toEqual([]);
    expect(extractReferencedMessageIds([{ name: "References" }])).toEqual([]);
  });
});

// Minimal table-routed mock: each test declares what email_log / contacts
// return; unexpected tables throw so a query-shape change fails the test.
type LogRow = {
  resend_message_id: string;
  tenant_id: string;
  contact_id: string | null;
  retry_of?: string | null;
  linked_conversation_id?: string | null;
};

function mockDb(handlers: {
  email_log?: LogRow[];
  emailLogError?: unknown;
  // Rows reachable by the retry_of hop, keyed by email_log.id (tenant-scoped).
  originals?: Record<string, { tenant_id: string; linked_conversation_id: string | null }>;
  originalError?: unknown;
  contacts?: { id: string; tenant_id: string }[];
  contactsError?: unknown;
}): {
  db: SupabaseClient;
  queried: string[];
  emailLogQuery: { columns: string | null; ids: string[] | null; limit: number | null };
  originalLookups: Record<string, string>[];
} {
  const queried: string[] = [];
  const emailLogQuery = { columns: null as string | null, ids: null as string[] | null, limit: null as number | null };
  const originalLookups: Record<string, string>[] = [];
  const db = {
    from(table: string) {
      queried.push(table);
      if (table === "email_log") {
        return {
          select: (columns: string) => ({
            // retry_of hop: .select(...).eq("id", x).eq("tenant_id", t).maybeSingle()
            eq: (c1: string, v1: string) => ({
              eq: (c2: string, v2: string) => ({
                maybeSingle: () => {
                  const filters: Record<string, string> = { columns, [c1]: v1, [c2]: v2 };
                  originalLookups.push(filters);
                  const hit = handlers.originals?.[filters.id ?? ""];
                  const scoped = hit && hit.tenant_id === filters.tenant_id ? hit : null;
                  return Promise.resolve({
                    data: scoped ? { linked_conversation_id: scoped.linked_conversation_id } : null,
                    error: handlers.originalError ?? null,
                  });
                },
              }),
            }),
            in: (_column: string, ids: string[]) => ({
              limit: (limit: number) => {
                emailLogQuery.columns = columns;
                emailLogQuery.ids = ids;
                emailLogQuery.limit = limit;
                return Promise.resolve({
                  data: (handlers.email_log ?? []).map((r) => ({
                    retry_of: null,
                    linked_conversation_id: null,
                    ...r,
                  })),
                  error: handlers.emailLogError ?? null,
                });
              },
            }),
          }),
        };
      }
      if (table === "contacts") {
        return {
          select: () => ({
            eq: () => ({
              limit: () =>
                Promise.resolve({
                  data: handlers.contactsError ? null : (handlers.contacts ?? []),
                  error: handlers.contactsError ?? null,
                }),
            }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  } as unknown as SupabaseClient;
  return { db, queried, emailLogQuery, originalLookups };
}

const CONV_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const CONV_B = "bbbbbbbb-0000-4000-8000-00000000000b";

describe("resolveInboundTenant", () => {
  it("resolves via References match and never consults the spoofable sender when it hits", async () => {
    const { db, queried } = mockDb({
      email_log: [{ resend_message_id: "msg-1", tenant_id: "t-1", contact_id: "c-9" }],
      contacts: [{ id: "attacker-planted", tenant_id: "t-EVIL" }],
    });
    const res = await resolveInboundTenant({ db, referencedIds: ["msg-1"], fromEmail: "a@b.com" });
    expect(res).toEqual({ method: "references", tenant_id: "t-1", contact_id: "c-9", conversation_id: null });
    expect(queried).not.toContain("contacts");
  });

  it("resolves same-tenant references by header order regardless of query row order", async () => {
    const { db, queried, emailLogQuery } = mockDb({
      email_log: [
        { resend_message_id: "msg-1", tenant_id: "t-1", contact_id: "c-1" },
        { resend_message_id: "msg-2", tenant_id: "t-1", contact_id: "c-2" },
      ],
    });

    const res = await resolveInboundTenant({
      db,
      referencedIds: ["msg-2", "msg-1", "msg-2"],
      fromEmail: "a@b.com",
    });

    expect(res).toEqual({ method: "references", tenant_id: "t-1", contact_id: "c-2", conversation_id: null });
    expect(emailLogQuery).toEqual({
      columns: REFERENCE_COLUMNS,
      ids: ["msg-2", "msg-1"],
      limit: 2,
    });
    expect(queried).not.toContain("contacts");
  });

  it("fails closed when references match more than one tenant", async () => {
    const { db, queried } = mockDb({
      email_log: [
        { resend_message_id: "msg-1", tenant_id: "t-1", contact_id: "c-1" },
        { resend_message_id: "msg-2", tenant_id: "t-2", contact_id: "c-2" },
      ],
      contacts: [{ id: "sender-contact", tenant_id: "t-1" }],
    });

    const res = await resolveInboundTenant({
      db,
      referencedIds: ["msg-1", "msg-2"],
      fromEmail: "a@b.com",
    });

    expect(res).toEqual({ method: "unresolved" });
    expect(queried).not.toContain("contacts");
  });

  it("fails loud on a reference query error without falling back to sender routing", async () => {
    const { db, queried, emailLogQuery } = mockDb({
      emailLogError: { code: "XX000" },
      contacts: [{ id: "sender-contact", tenant_id: "t-1" }],
    });

    const resolution = resolveInboundTenant({
      db,
      referencedIds: ["msg-1", "msg-2"],
      fromEmail: "a@b.com",
    });

    await expect(resolution).rejects.toThrow("email_log reference lookup failed");
    expect(emailLogQuery).toEqual({
      columns: REFERENCE_COLUMNS,
      ids: ["msg-1", "msg-2"],
      limit: 2,
    });
    expect(queried).not.toContain("contacts");
  });

  it("fails closed without querying when reference candidates exceed the bounded lookup", async () => {
    const { db, queried } = mockDb({
      contacts: [{ id: "sender-contact", tenant_id: "t-1" }],
    });

    const res = await resolveInboundTenant({
      db,
      referencedIds: Array.from({ length: 101 }, (_, index) => `msg-${index}`),
      fromEmail: "a@b.com",
    });

    expect(res).toEqual({ method: "unresolved" });
    expect(queried).toEqual([]);
  });

  it("skips the email_log query entirely when there are no referenced ids", async () => {
    const { db, queried } = mockDb({ contacts: [{ id: "c-1", tenant_id: "t-1" }] });
    const res = await resolveInboundTenant({ db, referencedIds: [], fromEmail: "a@b.com" });
    expect(res).toEqual({ method: "sender", tenant_id: "t-1", contact_id: "c-1" });
    expect(queried).not.toContain("email_log");
  });

  it("falls back to a UNIQUE sender match", async () => {
    const { db } = mockDb({ email_log: [], contacts: [{ id: "c-2", tenant_id: "t-2" }] });
    const res = await resolveInboundTenant({ db, referencedIds: ["nope"], fromEmail: "a@b.com" });
    expect(res).toEqual({ method: "sender", tenant_id: "t-2", contact_id: "c-2" });
  });

  it("fails closed to unresolved when the sender matches contacts in multiple tenants (forged-From safety)", async () => {
    const { db } = mockDb({
      contacts: [
        { id: "c-1", tenant_id: "t-1" },
        { id: "c-2", tenant_id: "t-2" },
      ],
    });
    const res = await resolveInboundTenant({ db, referencedIds: [], fromEmail: "shared@b.com" });
    expect(res).toEqual({ method: "unresolved" });
  });

  it("is unresolved when nothing matches", async () => {
    const { db } = mockDb({});
    const res = await resolveInboundTenant({ db, referencedIds: [], fromEmail: "stranger@b.com" });
    expect(res).toEqual({ method: "unresolved" });
  });

  it("fails loud on a sender lookup error instead of persisting a resolvable reply as unresolved", async () => {
    const { db } = mockDb({ contactsError: { code: "XX000" } });
    await expect(resolveInboundTenant({ db, referencedIds: [], fromEmail: "a@b.com" })).rejects.toThrow(
      "contacts sender lookup failed",
    );
  });
});

// #559 — the matched outbound email_log row carries the conversation it was
// sent from; resolution must hand THAT conversation to the attach step.
describe("resolveInboundTenant — conversation linkage (#559)", () => {
  it("returns the conversation linked by the earliest-referenced matched row", async () => {
    const { db } = mockDb({
      email_log: [
        { resend_message_id: "msg-1", tenant_id: "t-1", contact_id: "c-1", linked_conversation_id: CONV_A },
        { resend_message_id: "msg-2", tenant_id: "t-1", contact_id: "c-1", linked_conversation_id: CONV_B },
      ],
    });
    const res = await resolveInboundTenant({ db, referencedIds: ["msg-2", "msg-1"], fromEmail: "a@b.com" });
    expect(res).toEqual({ method: "references", tenant_id: "t-1", contact_id: "c-1", conversation_id: CONV_B });
  });

  it("follows retry_of one hop, tenant-scoped, when a soft-bounce re-send carries no linkage", async () => {
    const { db, originalLookups } = mockDb({
      email_log: [{ resend_message_id: "msg-retry", tenant_id: "t-1", contact_id: "c-1", retry_of: "log-orig" }],
      originals: { "log-orig": { tenant_id: "t-1", linked_conversation_id: CONV_A } },
    });
    const res = await resolveInboundTenant({ db, referencedIds: ["msg-retry"], fromEmail: "a@b.com" });
    expect(res).toEqual({ method: "references", tenant_id: "t-1", contact_id: "c-1", conversation_id: CONV_A });
    expect(originalLookups).toEqual([
      {
        columns: "linked_conversation_id:template_variables->>conversation_id",
        id: "log-orig",
        tenant_id: "t-1",
      },
    ]);
  });

  it("does not take linkage from a retry origin in another tenant", async () => {
    const { db } = mockDb({
      email_log: [{ resend_message_id: "msg-retry", tenant_id: "t-1", contact_id: "c-1", retry_of: "log-orig" }],
      originals: { "log-orig": { tenant_id: "t-OTHER", linked_conversation_id: CONV_A } },
    });
    const res = await resolveInboundTenant({ db, referencedIds: ["msg-retry"], fromEmail: "a@b.com" });
    expect(res).toMatchObject({ method: "references", conversation_id: null });
  });

  it("fails loud when the retry-origin lookup errors", async () => {
    const { db } = mockDb({
      email_log: [{ resend_message_id: "msg-retry", tenant_id: "t-1", contact_id: "c-1", retry_of: "log-orig" }],
      originalError: { code: "XX000" },
    });
    await expect(resolveInboundTenant({ db, referencedIds: ["msg-retry"], fromEmail: "a@b.com" })).rejects.toThrow(
      "email_log retry-origin lookup failed",
    );
  });

  it("treats an empty recorded linkage as no linkage", async () => {
    const { db } = mockDb({
      email_log: [{ resend_message_id: "msg-1", tenant_id: "t-1", contact_id: "c-1", linked_conversation_id: "" }],
    });
    const res = await resolveInboundTenant({ db, referencedIds: ["msg-1"], fromEmail: "a@b.com" });
    expect(res).toMatchObject({ conversation_id: null });
  });
});

// Table-routed mock for the timeline-attach writes. Mirrors the exact chains
// attachInboundToTimeline drives; unexpected tables throw. `conversations` is a
// tiny filterable store so linkage tests exercise real tenant/contact/id
// scoping rather than a canned answer.
type ConvRow = { id: string; tenant_id: string; contact_id: string; created_at: string };

function attachDb(cfg: {
  conversations?: ConvRow[];
  // Shorthand: rows for (t-1, c-1), newest first.
  existingConv?: { id: string }[];
  convSelectError?: unknown;
  convInsert?: { data: { id: string } | null; error: unknown };
  msgInsertError?: { code?: string } | null;
  dupMessage?: { conversation_id: string } | null;
  msgSelectError?: unknown;
}): {
  db: SupabaseClient;
  inserted: { conversations: Record<string, unknown>[]; messages: Record<string, unknown>[] };
  convQueries: { filters: Record<string, string>; mode: "linked" | "most_recent" }[];
} {
  const inserted = { conversations: [] as Record<string, unknown>[], messages: [] as Record<string, unknown>[] };
  const convQueries: { filters: Record<string, string>; mode: "linked" | "most_recent" }[] = [];
  const storedMessages: Record<string, unknown>[] = [];
  const store: ConvRow[] =
    cfg.conversations ??
    (cfg.existingConv ?? []).map((c, i) => ({
      id: c.id,
      tenant_id: "t-1",
      contact_id: "c-1",
      created_at: `2026-01-${String(30 - i).padStart(2, "0")}`,
    }));
  const matching = (filters: Record<string, string>): ConvRow[] =>
    store.filter((r) => Object.entries(filters).every(([k, v]) => (r as Record<string, string>)[k] === v));

  const db = {
    from(table: string) {
      if (table === "conversations") {
        return {
          select: () => {
            const filters: Record<string, string> = {};
            const chain = {
              eq: (col: string, val: string) => {
                filters[col] = val;
                return chain;
              },
              maybeSingle: () => {
                convQueries.push({ filters: { ...filters }, mode: "linked" });
                const rows = matching(filters);
                return Promise.resolve({ data: rows[0] ? { id: rows[0].id } : null, error: cfg.convSelectError ?? null });
              },
              order: () => ({
                limit: () => {
                  convQueries.push({ filters: { ...filters }, mode: "most_recent" });
                  const rows = matching(filters).sort((a, b) => b.created_at.localeCompare(a.created_at));
                  return Promise.resolve({
                    data: rows.slice(0, 1).map((r) => ({ id: r.id })),
                    error: cfg.convSelectError ?? null,
                  });
                },
              }),
            };
            return chain;
          },
          insert: (row: Record<string, unknown>) => {
            inserted.conversations.push(row);
            const n = inserted.conversations.length;
            return {
              select: () => ({
                // Distinct ids per create, so a test can tell a second empty
                // conversation from the first.
                single: () =>
                  Promise.resolve(cfg.convInsert ?? { data: { id: n === 1 ? "conv-new" : `conv-new-${n}` }, error: null }),
              }),
            };
          },
        };
      }
      if (table === "messages") {
        // Models the partial UNIQUE(tenant_id, source_message_id) index: a
        // second insert of the same provider id raises 23505.
        return {
          insert: (row: Record<string, unknown>) => {
            inserted.messages.push(row);
            if (cfg.msgInsertError) return Promise.resolve({ error: cfg.msgInsertError });
            const clash = storedMessages.some(
              (m) => m.tenant_id === row.tenant_id && m.source_message_id === row.source_message_id,
            );
            if (clash) return Promise.resolve({ error: { code: "23505" } });
            storedMessages.push(row);
            return Promise.resolve({ error: null });
          },
          select: () => {
            const filters: Record<string, unknown> = {};
            const chain = {
              eq: (col: string, val: unknown) => {
                filters[col] = val;
                return chain;
              },
              maybeSingle: () => {
                if (cfg.msgSelectError) return Promise.resolve({ data: null, error: cfg.msgSelectError });
                const hit = storedMessages.find((m) => Object.entries(filters).every(([k, v]) => m[k] === v));
                const data = hit ? { conversation_id: hit.conversation_id as string } : (cfg.dupMessage ?? null);
                return Promise.resolve({ data, error: null });
              },
            };
            return chain;
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  } as unknown as SupabaseClient;
  return { db, inserted, convQueries };
}

describe("attachInboundToTimeline", () => {
  const base = {
    tenant_id: "t-1",
    contact_id: "c-1",
    providerMessageId: "inb-9",
    subject: "Re: deck",
    text: "See you there",
    linkedConversationId: null,
  };

  it("attaches to the contact's existing conversation, tagging source + the provider id for dedup", async () => {
    const { db, inserted } = attachDb({ existingConv: [{ id: "conv-1" }] });
    const res = await attachInboundToTimeline({ db, ...base });
    expect(res).toEqual({ status: "attached", conversation_id: "conv-1" });
    expect(inserted.conversations).toHaveLength(0);
    expect(inserted.messages[0]).toMatchObject({
      tenant_id: "t-1",
      conversation_id: "conv-1",
      role: "user",
      content: "See you there",
      source: "email",
      source_message_id: "inb-9",
    });
  });

  it("creates a conversation titled from the subject when the contact has none", async () => {
    const { db, inserted } = attachDb({ existingConv: [], convInsert: { data: { id: "conv-new" }, error: null } });
    const res = await attachInboundToTimeline({ db, ...base });
    expect(res).toEqual({ status: "attached", conversation_id: "conv-new" });
    expect(inserted.conversations[0]).toMatchObject({ tenant_id: "t-1", contact_id: "c-1", title: "Re: deck", status: "active" });
    expect(inserted.messages[0]).toMatchObject({ conversation_id: "conv-new", source_message_id: "inb-9" });
  });

  it("uses a default title when the subject is blank", async () => {
    const { db, inserted } = attachDb({ existingConv: [], convInsert: { data: { id: "conv-new" }, error: null } });
    await attachInboundToTimeline({ db, ...base, subject: "   " });
    expect(inserted.conversations[0]!.title).toBe("Email reply");
  });

  it("stores a placeholder when the body is unavailable (content is NOT NULL)", async () => {
    const { db, inserted } = attachDb({ existingConv: [{ id: "conv-1" }] });
    await attachInboundToTimeline({ db, ...base, text: null });
    expect(inserted.messages[0]!.content).toBe("(Email reply — body unavailable.)");
  });

  it("is idempotent — a redelivered provider id (23505) no-ops and returns where it landed", async () => {
    const { db } = attachDb({ existingConv: [{ id: "conv-1" }], msgInsertError: { code: "23505" }, dupMessage: { conversation_id: "conv-earlier" } });
    const res = await attachInboundToTimeline({ db, ...base });
    expect(res).toEqual({ status: "duplicate", conversation_id: "conv-earlier" });
  });

  it("surfaces a hard DB error (non-23505) so the webhook returns 500 and the provider retries", async () => {
    const { db } = attachDb({ existingConv: [{ id: "conv-1" }], msgInsertError: { code: "XX000" } });
    expect(await attachInboundToTimeline({ db, ...base })).toEqual({ status: "error" });
  });

  it("surfaces a conversation-lookup error as error (no message written)", async () => {
    const { db, inserted } = attachDb({ convSelectError: { code: "XX000" } });
    expect(await attachInboundToTimeline({ db, ...base })).toEqual({ status: "error" });
    expect(inserted.messages).toHaveLength(0);
  });
});

// #559 — two conversations for the same contact. The reply references an email
// sent from the OLDER one (A); the contact has since started a newer one (B).
// Before #559 the reply landed in B (most recent); it must land in A.
describe("attachInboundToTimeline — conversation linkage (#559)", () => {
  const twoConversations: ConvRow[] = [
    { id: CONV_A, tenant_id: "t-1", contact_id: "c-1", created_at: "2026-01-01" },
    { id: CONV_B, tenant_id: "t-1", contact_id: "c-1", created_at: "2026-02-01" },
  ];
  const base = { tenant_id: "t-1", contact_id: "c-1", providerMessageId: "inb-9", subject: "Re: deck", text: "hi" };

  it("attaches to the linked conversation, not the contact's most recent one", async () => {
    const { db, inserted, convQueries } = attachDb({ conversations: twoConversations });
    const res = await attachInboundToTimeline({ db, ...base, linkedConversationId: CONV_A });
    expect(res).toEqual({ status: "attached", conversation_id: CONV_A });
    expect(inserted.messages[0]).toMatchObject({ conversation_id: CONV_A, tenant_id: "t-1" });
    expect(inserted.conversations).toHaveLength(0);
    // Validated under tenant AND contact, and the most-recent guess never ran.
    expect(convQueries).toEqual([{ filters: { tenant_id: "t-1", contact_id: "c-1", id: CONV_A }, mode: "linked" }]);
  });

  it("without linkage keeps the most-recent choice (sends made outside a conversation)", async () => {
    const { db, inserted } = attachDb({ conversations: twoConversations });
    await attachInboundToTimeline({ db, ...base, linkedConversationId: null });
    expect(inserted.messages[0]).toMatchObject({ conversation_id: CONV_B });
  });

  it("never uses a linked conversation owned by another contact, and does not fall back to most recent", async () => {
    const foreign = "cccccccc-0000-4000-8000-00000000000c";
    const { db, inserted } = attachDb({
      conversations: [...twoConversations, { id: foreign, tenant_id: "t-1", contact_id: "c-OTHER", created_at: "2026-03-01" }],
    });
    const res = await attachInboundToTimeline({ db, ...base, linkedConversationId: foreign });
    expect(res).toEqual({ status: "attached", conversation_id: "conv-new" });
    expect(inserted.conversations[0]).toMatchObject({ tenant_id: "t-1", contact_id: "c-1" });
    expect(inserted.messages[0]).toMatchObject({ conversation_id: "conv-new" });
  });

  it("never uses a linked conversation in another tenant", async () => {
    const otherTenantConv = "dddddddd-0000-4000-8000-00000000000d";
    const { db, inserted } = attachDb({
      conversations: [...twoConversations, { id: otherTenantConv, tenant_id: "t-2", contact_id: "c-1", created_at: "2026-03-01" }],
    });
    await attachInboundToTimeline({ db, ...base, linkedConversationId: otherTenantConv });
    expect(inserted.messages[0]).toMatchObject({ conversation_id: "conv-new", tenant_id: "t-1" });
  });

  it("gives a deleted linked conversation a fresh conversation, not the most recent one", async () => {
    const { db, inserted } = attachDb({ conversations: twoConversations });
    await attachInboundToTimeline({ db, ...base, linkedConversationId: "eeeeeeee-0000-4000-8000-00000000000e" });
    expect(inserted.messages[0]).toMatchObject({ conversation_id: "conv-new" });
  });

  it("does not query a malformed recorded linkage and does not attach it to an existing conversation", async () => {
    const { db, inserted, convQueries } = attachDb({ conversations: twoConversations });
    await attachInboundToTimeline({ db, ...base, linkedConversationId: "not-a-uuid'; drop" });
    expect(convQueries).toEqual([]);
    expect(inserted.messages[0]).toMatchObject({ conversation_id: "conv-new" });
  });

  it("surfaces a linked-lookup error as error so the provider retries", async () => {
    const { db, inserted } = attachDb({ conversations: twoConversations, convSelectError: { code: "XX000" } });
    expect(await attachInboundToTimeline({ db, ...base, linkedConversationId: CONV_A })).toEqual({ status: "error" });
    expect(inserted.messages).toHaveLength(0);
  });

  // The webhook redelivers until it gets a 2xx. With an unusable linkage every
  // delivery used to create another empty conversation for the contact before
  // the message insert hit 23505 — one stray thread per retry.
  it("redeliveries of a reply with a dead linkage create exactly one conversation", async () => {
    const { db, inserted } = attachDb({ conversations: twoConversations });
    const deleted = "eeeeeeee-0000-4000-8000-00000000000e";
    const first = await attachInboundToTimeline({ db, ...base, linkedConversationId: deleted });
    const second = await attachInboundToTimeline({ db, ...base, linkedConversationId: deleted });
    const third = await attachInboundToTimeline({ db, ...base, linkedConversationId: deleted });
    expect(first).toEqual({ status: "attached", conversation_id: "conv-new" });
    expect(second).toEqual({ status: "duplicate", conversation_id: "conv-new" });
    expect(third).toEqual({ status: "duplicate", conversation_id: "conv-new" });
    expect(inserted.conversations).toHaveLength(1);
    expect(inserted.messages).toHaveLength(1);
  });

  it("surfaces an error from the prior-delivery lookup without creating a conversation", async () => {
    const { db, inserted } = attachDb({ conversations: twoConversations, msgSelectError: { code: "XX000" } });
    const res = await attachInboundToTimeline({ db, ...base, linkedConversationId: "not-a-uuid" });
    expect(res).toEqual({ status: "error" });
    expect(inserted.conversations).toHaveLength(0);
    expect(inserted.messages).toHaveLength(0);
  });
});


describe("fetchReceivedEmail (best-effort)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("returns text + headers on success", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ text: "hi", headers: { References: "<a@b>" } }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const res = await fetchReceivedEmail("abc-123");
    expect(res).toEqual({ text: "hi", headers: { References: "<a@b>" } });
    // #559 — pinned to Resend's documented "Retrieve Received Email" path.
    expect(fetchSpy).toHaveBeenCalledWith("https://api.resend.com/emails/receiving/abc-123", {
      headers: { Authorization: "Bearer re_test" },
    });
  });

  it("returns null (not throw) on API error so metadata-only processing continues", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 404 })));
    expect(await fetchReceivedEmail("abc-123")).toBeNull();
  });

  it("refuses a path-traversal-shaped email id without calling fetch", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await fetchReceivedEmail("../emails?x=1")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns null when RESEND_API_KEY is unset", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await fetchReceivedEmail("abc-123")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("fetchReceivedEmailAttachment (#559)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  // Shape from Resend's "Retrieve Attachment" (received email) reference.
  const documented = {
    object: "attachment",
    id: "att-1",
    filename: "deck-plan.pdf",
    size: 4096,
    content_type: "application/pdf",
    content_disposition: null,
    content_id: null,
    download_url: "https://cdn.resend.app/email-1/attachments/att-1?signature=sig",
    // timebomb-audited: provider expires_at is only echoed back; never compared with the clock
    expires_at: "2026-12-10T01:00:00.000Z",
  };

  it("calls the documented received-email-attachment path with a bearer header and returns the signed URL", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const fetchSpy = vi.fn().mockResolvedValue(new Response(JSON.stringify(documented), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const res = await fetchReceivedEmailAttachment("email-1", "att-1");
    expect(fetchSpy).toHaveBeenCalledWith("https://api.resend.com/emails/receiving/email-1/attachments/att-1", {
      headers: { Authorization: "Bearer re_test" },
    });
    expect(res).toEqual({
      filename: "deck-plan.pdf",
      content_type: "application/pdf",
      size: 4096,
      download_url: documented.download_url,
      expires_at: documented.expires_at,
    });
  });

  it("refuses path-shaped ids without calling fetch", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await fetchReceivedEmailAttachment("email-1", "../../emails")).toBeNull();
    expect(await fetchReceivedEmailAttachment("email-1/x", "att-1")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns null on a provider error or a non-https / missing download_url", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 404 })));
    expect(await fetchReceivedEmailAttachment("email-1", "att-1")).toBeNull();
    for (const download_url of ["javascript:alert(1)", "http://cdn.resend.app/x", undefined]) {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...documented, download_url }), { status: 200 })),
      );
      expect(await fetchReceivedEmailAttachment("email-1", "att-1")).toBeNull();
    }
  });

  it("returns null when RESEND_API_KEY is unset", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await fetchReceivedEmailAttachment("email-1", "att-1")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
