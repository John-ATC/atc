// Cross-tenant booking ownership check — #715
//
// POST /api/bookings/[id]/resources must return 404 when the booking UUID
// belongs to a different tenant. Pre-fix: the route skipped the ownership
// check and would attempt to create trip_resources for any UUID, allowing
// cross-tenant resource creation.
//
// GET applies the same check: a booking outside the caller's tenant is 404,
// not "200 with no resources page".

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  bookingRow: null as { id: string } | null,
  bookingError: null as { message: string } | null,
  existingResource: null as Record<string, unknown> | null,
  from: vi.fn(),
  eq: vi.fn(),
}));

vi.mock("@/lib/auth/assert-permission", () => ({
  assertPermission: vi.fn(async () => ({
    ctx: { tenant_id: "t-owner" },
    user: { id: "u-1" },
  })),
}));

vi.mock("@/lib/db/service-role-client", () => ({
  createServiceRoleClient: () => ({
    from: (table: string) => {
      mocks.from(table);
      const terminal = {
        maybeSingle: async () => {
          if (table === "bookings") {
            return { data: mocks.bookingRow, error: mocks.bookingError };
          }
          // trip_resources read (GET) / idempotency check (POST)
          return { data: mocks.existingResource, error: null };
        },
        single: async () => ({ data: null, error: { message: "no row" } }),
      };
      return {
        select: () => ({
          // Both filters are recorded: this is the service-role client, so the tenant filter
          // is the only thing keeping the lookup inside the caller's tenant.
          eq: (col1: string, val1: unknown) => {
            mocks.eq(table, col1, val1);
            return {
              eq: (col2: string, val2: unknown) => {
                mocks.eq(table, col2, val2);
                return terminal;
              },
              single: terminal.single,
            };
          },
        }),
        insert: () => ({
          select: () => ({
            single: async () => ({ data: { id: "tr-1", booking_id: "b-1", tenant_id: "t-owner" }, error: null }),
          }),
        }),
      };
    },
  }),
}));

vi.mock("@/lib/deliverables/tier-gate", () => ({
  assertDeliverablesAvailable: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/deliverables/token", () => ({
  newAccessToken: () => "tok-test",
}));

const { GET, POST } = await import("@/app/api/bookings/[id]/resources/route");

function makeReq(
  bookingId: string,
  method: "GET" | "POST" = "POST",
): [Request, { params: Promise<{ id: string }> }] {
  return [
    new Request(`http://localhost/api/bookings/${bookingId}/resources`, { method }),
    { params: Promise.resolve({ id: bookingId }) },
  ];
}

beforeEach(() => {
  mocks.from.mockClear();
  mocks.eq.mockClear();
});

describe("POST /api/bookings/[id]/resources — ownership check (#715)", () => {
  it("returns 404 when booking does not belong to the current tenant", async () => {
    mocks.bookingRow = null; // no row matching (tenant_id + booking_id) combo
    mocks.bookingError = null;
    mocks.existingResource = null;

    const res = await POST(...makeReq("b-other-tenant"));
    expect(res.status).toBe(404);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("not_found");
  });

  it("returns 200 for idempotent request when booking is owned by tenant", async () => {
    mocks.bookingRow = { id: "b-1" }; // booking exists and belongs to tenant
    mocks.bookingError = null;
    mocks.existingResource = { id: "tr-1", booking_id: "b-1" };

    const res = await POST(...makeReq("b-1"));
    expect(res.status).toBe(200);
    const body = await res.json() as { created: boolean };
    expect(body.created).toBe(false);
  });

  it("returns 500 when booking lookup fails with a DB error", async () => {
    mocks.bookingRow = null;
    mocks.bookingError = { message: "connection failed" };
    mocks.existingResource = null;

    const res = await POST(...makeReq("b-1"));
    expect(res.status).toBe(500);
  });
});

describe("GET /api/bookings/[id]/resources — ownership check", () => {
  it("returns the resources page when the booking is owned by the tenant, looking it up by id and tenant", async () => {
    mocks.bookingRow = { id: "b-1" };
    mocks.bookingError = null;
    mocks.existingResource = { id: "tr-1", booking_id: "b-1" };

    const res = await GET(...makeReq("b-1", "GET"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ resources: { id: "tr-1", booking_id: "b-1" } });
    expect(mocks.eq).toHaveBeenCalledWith("bookings", "id", "b-1");
    expect(mocks.eq).toHaveBeenCalledWith("bookings", "tenant_id", "t-owner");
  });

  it("returns { resources: null } for an owned booking that has no resources page yet", async () => {
    mocks.bookingRow = { id: "b-1" };
    mocks.bookingError = null;
    mocks.existingResource = null;

    const res = await GET(...makeReq("b-1", "GET"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ resources: null });
  });

  it("returns 404 and never reads trip_resources when the booking is not in the caller's tenant", async () => {
    // WHY: "200 { resources: null }" would tell a caller that another tenant's booking id is
    // a booking of theirs that simply has no resources page. A resource row is staged so
    // that a route skipping the check would answer 200 with it.
    mocks.bookingRow = null;
    mocks.bookingError = null;
    mocks.existingResource = { id: "tr-1", booking_id: "b-other-tenant" };

    const res = await GET(...makeReq("b-other-tenant", "GET"));
    expect(res.status).toBe(404);
    expect((await res.json() as { error: string }).error).toBe("not_found");
    expect(mocks.from).not.toHaveBeenCalledWith("trip_resources");
  });

  it("returns 500 and never reads trip_resources when the booking lookup fails with a DB error", async () => {
    mocks.bookingRow = null;
    mocks.bookingError = { message: "connection failed" };
    mocks.existingResource = null;

    const res = await GET(...makeReq("b-1", "GET"));
    expect(res.status).toBe(500);
    expect(mocks.from).not.toHaveBeenCalledWith("trip_resources");
  });
});
