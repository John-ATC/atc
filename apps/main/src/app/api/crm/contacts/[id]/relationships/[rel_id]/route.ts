// §12.2 — Remove a contact relationship edge.

import { assertPermission } from "@/lib/auth/assert-permission";
import { tenantClient } from "@/lib/db/tenant-client";
import { respondToAuthError } from "@/lib/auth/respond";
import { dbErrorResponse } from "@/lib/api/db-error-response";

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string; rel_id: string }> },
): Promise<Response> {
  try {
    const { ctx } = await assertPermission(req, { resource: "contacts", action: "update" });
    const db = tenantClient(ctx);
    const { id: from_contact_id, rel_id } = await params;

    const { data, error } = await db
      .from("contact_relationships")
      .delete()
      .eq("id", rel_id)
      .eq("from_contact_id", from_contact_id)
      .select("id");

    if (error) return dbErrorResponse(error);
    if ((data ?? []).length === 0) return Response.json({ error: "relationship_not_found" }, { status: 404 });
    return new Response(null, { status: 204 });
  } catch (err) {
    return respondToAuthError(err);
  }
}
