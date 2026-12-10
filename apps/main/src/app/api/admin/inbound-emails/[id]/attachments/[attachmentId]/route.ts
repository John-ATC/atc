// #559 — on-demand fetch of one attachment from an inbound persona email.
//
// GET /api/admin/inbound-emails/<inbound_emails.id>/attachments/<attachment id>
// → { filename, content_type, size, download_url, expires_at }. No blob storage:
// Resend's received-email-attachment API returns a short-lived signed URL.
//
// Identifier scoping: the caller never supplies the provider email id. It is
// read from the inbound_emails row, and the attachment id must appear in that
// row's recorded attachment list, so this route cannot be used to pull an
// arbitrary message's attachments from the Resend account.
//
// Superadmin only (operator ruling on PR #702): attachment bytes are more
// sensitive than the list's metadata, which the wider email_samples area sees.

import { assertPlatformRole, PlatformAdminError } from "@/lib/auth/assert-platform-admin";
import { withPlatformAdminAudit } from "@/lib/db/platform-admin-client";
import { dbErrorResponse } from "@/lib/api/db-error-response";
import { fetchReceivedEmailAttachment } from "@/lib/email/inbound";
import { isUuid } from "@/lib/validation/schemas";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; attachmentId: string }> },
): Promise<Response> {
  let adminUserId: string;
  try {
    adminUserId = (await assertPlatformRole(req, ["superadmin"])).admin_user_id;
  } catch (e) {
    if (e instanceof PlatformAdminError) return e.toResponse();
    throw e;
  }

  const { id, attachmentId } = await params;
  if (!isUuid(id)) return Response.json({ error: "not_found" }, { status: 404 });

  let row: { provider_message_id: string; attachments: unknown } | null;
  try {
    row = await withPlatformAdminAudit(
      {
        admin_user_id: adminUserId,
        reason: "cross_tenant_admin",
        operation: "inbound_emails.attachment_fetch",
      },
      async (db) => {
        const { data, error } = await db
          .from("inbound_emails")
          .select("provider_message_id, attachments:raw_payload->attachments")
          .eq("id", id)
          .maybeSingle();
        if (error) throw error;
        return data as { provider_message_id: string; attachments: unknown } | null;
      },
    );
  } catch (err) {
    return dbErrorResponse(err);
  }
  if (!row) return Response.json({ error: "not_found" }, { status: 404 });

  const recorded = Array.isArray(row.attachments) ? row.attachments : [];
  if (!recorded.some((a) => (a as { id?: unknown } | null)?.id === attachmentId)) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const attachment = await fetchReceivedEmailAttachment(row.provider_message_id, attachmentId);
  if (!attachment) return Response.json({ error: "attachment_unavailable" }, { status: 502 });

  return Response.json(attachment, { headers: { "Cache-Control": "no-store" } });
}
