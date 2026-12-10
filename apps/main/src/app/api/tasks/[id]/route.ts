// BP37 §37.2 — Task PATCH (status/snooze/edit) + DELETE.

import { z } from "zod";
import { assertPermission } from "@/lib/auth/assert-permission";
import { tenantClient } from "@/lib/db/tenant-client";
import { respondToAuthError } from "@/lib/auth/respond";
import { dbErrorResponse } from "@/lib/api/db-error-response";
import { TASK_PRIORITIES } from "@/lib/tasks/constants";

const TaskPatchSchema = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  status: z.enum(["open", "in_progress", "completed", "snoozed", "cancelled"]).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  due_at: z.string().datetime().nullable().optional(),
  snoozed_until: z.string().datetime().nullable().optional(),
  assigned_to_user_id: z.string().guid().nullable().optional(),
});

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { ctx } = await assertPermission(req, { resource: "tasks", action: "update" });
    const { id } = await params;
    const db = tenantClient(ctx);

    const body = await req.json();
    const parsed = TaskPatchSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "invalid_body", details: parsed.error.issues }, { status: 400 });
    }

    if (parsed.data.assigned_to_user_id) {
      const { data: assignee, error: assigneeErr } = await db
        .from("users")
        .select("id")
        .eq("id", parsed.data.assigned_to_user_id)
        .maybeSingle();
      if (assigneeErr) return dbErrorResponse(assigneeErr);
      if (!assignee) return Response.json({ error: "assignee_not_found" }, { status: 404 });
    }

    const update: Record<string, unknown> = { ...parsed.data, updated_at: new Date().toISOString() };
    if (parsed.data.status === "completed") {
      update.completed_at = new Date().toISOString();
    }

    const { data, error } = await db.from("tasks").update(update).eq("id", id).select().maybeSingle();
    if (error) return dbErrorResponse(error);
    if (!data) return Response.json({ error: "not_found" }, { status: 404 });
    return Response.json(data);
  } catch (err) {
    return respondToAuthError(err);
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { ctx } = await assertPermission(req, { resource: "tasks", action: "delete" });
    const { id } = await params;
    const db = tenantClient(ctx);
    const { error } = await db.from("tasks").delete().eq("id", id);
    if (error) return dbErrorResponse(error);
    return Response.json({ deleted: true });
  } catch (err) {
    return respondToAuthError(err);
  }
}
