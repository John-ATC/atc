// BP39 §39.2 — Generate (or fetch) the booking's itinerary draft.
//
// POST creates a draft if one doesn't exist (idempotent: returns the
// existing draft if booking already has one).
// GET fetches the current itinerary (any status) for the agent.

import { assertPermission } from "@/lib/auth/assert-permission";
import { createServiceRoleClient } from "@/lib/db/service-role-client";
import { assertDeliverablesAvailable } from "@/lib/deliverables/tier-gate";
import { newAccessToken } from "@/lib/deliverables/token";
import { respondToAuthError } from "@/lib/auth/respond";
import { dbErrorResponse } from "@/lib/api/db-error-response";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { ctx } = await assertPermission(req, { resource: "bookings.itinerary", action: "read" });
    const { id: bookingId } = await params;
    const svc = createServiceRoleClient();
    // A booking outside the caller's tenant is not found, rather than "has no itinerary".
    const { data: booking, error: bookingErr } = await svc
      .from("bookings")
      .select("id")
      .eq("id", bookingId)
      .eq("tenant_id", ctx.tenant_id)
      .maybeSingle();
    if (bookingErr) return dbErrorResponse(bookingErr);
    if (!booking) return Response.json({ error: "booking_not_found" }, { status: 404 });
    const { data, error } = await svc
      .from("trip_itineraries")
      .select("*")
      .eq("tenant_id", ctx.tenant_id)
      .eq("booking_id", bookingId)
      .maybeSingle();
    if (error) return dbErrorResponse(error);
    return Response.json({ itinerary: data ?? null });
  } catch (err) {
    return respondToAuthError(err);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { ctx } = await assertPermission(req, { resource: "bookings.itinerary", action: "create" });
    const { id: bookingId } = await params;
    const svc = createServiceRoleClient();

    const gate = await assertDeliverablesAvailable(ctx.tenant_id, svc);
    if (!gate.ok) return Response.json({ error: gate.reason }, { status: 403 });

    // Tenant-scope check on the booking.
    const { data: booking, error: bookingErr } = await svc
      .from("bookings")
      .select("id, tenant_id")
      .eq("id", bookingId)
      .maybeSingle();
    if (bookingErr) return dbErrorResponse(bookingErr);
    if (!booking || (booking as { tenant_id: string }).tenant_id !== ctx.tenant_id) {
      return Response.json({ error: "booking_not_found" }, { status: 404 });
    }

    // Idempotent.
    const { data: existing } = await svc
      .from("trip_itineraries")
      .select("*")
      .eq("booking_id", bookingId)
      .maybeSingle();
    if (existing) return Response.json({ itinerary: existing, created: false });

    const { data: created, error } = await svc
      .from("trip_itineraries")
      .insert({
        tenant_id: ctx.tenant_id,
        booking_id: bookingId,
        access_token: newAccessToken(),
        status: "draft",
      })
      .select()
      .single();
    if (error) return dbErrorResponse(error);
    return Response.json({ itinerary: created, created: true }, { status: 201 });
  } catch (err) {
    return respondToAuthError(err);
  }
}
