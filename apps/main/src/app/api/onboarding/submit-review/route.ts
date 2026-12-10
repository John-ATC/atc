// §15.10 — Onboarding Stage 11: Submit for platform review.
// Sets review_decision = 'pending', emits tenant.submitted_for_review event.

import { assertPermission } from "@/lib/auth/assert-permission";
import { InvalidStageTransitionError, progressTo } from "@/lib/onboarding/state-machine";
import { tenantClient } from "@/lib/db/tenant-client";
import { inngest } from "@/inngest/client";
import { respondToAuthError } from "@/lib/auth/respond";
import { dbErrorResponse } from "@/lib/api/db-error-response";

export async function POST(req: Request): Promise<Response> {
  try {
    const { ctx } = await assertPermission(req, { resource: "onboarding", action: "review:submit" });

    // The stage moves first, so a tenant that cannot enter review is never marked as pending.
    // progressTo also returns quietly for a tenant already at or past review, so the write below
    // is limited to a tenant that is at the review stage now.
    try {
      await progressTo(ctx.tenant_id, "review_submitted");
    } catch (err) {
      if (err instanceof InvalidStageTransitionError) {
        return Response.json({ error: "invalid_stage_transition" }, { status: 409 });
      }
      throw err;
    }

    const db = tenantClient(ctx);
    const { data, error } = await db
      .from("tenants")
      .update({ review_decision: "pending" })
      .eq("id", ctx.tenant_id)
      .eq("onboarding_stage", "review_submitted")
      .select("id");

    if (error) {
      return dbErrorResponse(error);
    }
    if (!data?.length) {
      return Response.json({ error: "invalid_stage_transition" }, { status: 409 });
    }

    await inngest.send({
      name: "tenant.submitted_for_review",
      data: { tenant_id: ctx.tenant_id },
    });

    return Response.json({ ok: true, stage: "review_submitted" });
  } catch (err) {
    return respondToAuthError(err);
  }
}
