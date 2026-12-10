// #616 — PATCH /api/bookings/:id writes bookings.currency, which two display
// paths render with a /100 scale (JPY 1000 would show as 10.00). Only 2-decimal
// currencies may be stored; a rejected one must 400 before any update.

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  assertPermission: vi.fn(),
  tenantClient: vi.fn(),
  safeAwait: vi.fn(),
}));

vi.mock("@/lib/auth/assert-permission", () => ({ assertPermission: mocks.assertPermission }));
vi.mock("@/lib/db/tenant-client", () => ({ tenantClient: mocks.tenantClient }));
vi.mock("@/lib/auth/respond", () => ({
  respondToAuthError: () => Response.json({ error: "auth" }, { status: 401 }),
}));
vi.mock("@/lib/db/safe-mutation", () => ({ safeAwait: mocks.safeAwait, safeAwaitRowCount: vi.fn() }));
vi.mock("@/lib/canonical/resolve-canonical", () => ({
  resolveCanonical: vi.fn().mockResolvedValue({ matched: false }),
}));

import { PATCH } from "@/app/api/bookings/[id]/route";

const updateSpy = vi.fn();
function makeDb(status: string) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { id: "b-1", status }, error: null }) }),
      }),
      update: (patch: Record<string, unknown>) => {
        updateSpy(patch);
        return { eq: () => Promise.resolve({ error: null }) };
      },
    }),
  };
}

function patchReq(body: Record<string, unknown>): Request {
  return new Request("http://localhost/api/bookings/b-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const params = Promise.resolve({ id: "b-1" });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertPermission.mockResolvedValue({ ctx: { tenant_id: "t-1" } });
  mocks.tenantClient.mockReturnValue(makeDb("draft"));
  mocks.safeAwait.mockImplementation(async (q: unknown) => q);
});

describe("bookings PATCH — currency guard (#616)", () => {
  it.each(["JPY", "KWD", "ZZZ", "jpy", null])("returns 400 and performs no update for currency %j", async (currency) => {
    const res = await PATCH(patchReq({ currency, cabin_category: "Balcony" }), { params });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_currency");
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("rejects an unsupported currency in pending_host_review too", async () => {
    mocks.tenantClient.mockReturnValue(makeDb("pending_host_review"));
    const res = await PATCH(patchReq({ currency: "JPY" }), { params });

    expect(res.status).toBe(400);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("writes an accepted currency in canonical uppercase", async () => {
    const res = await PATCH(patchReq({ currency: "cop" }), { params });

    expect(res.status).toBe(200);
    expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({ currency: "COP" }));
  });

  it("still succeeds when currency is omitted (no currency key written)", async () => {
    const res = await PATCH(patchReq({ cabin_category: "Balcony" }), { params });

    expect(res.status).toBe(200);
    expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({ cabin_category: "Balcony" }));
    expect(updateSpy.mock.calls[0]![0]).not.toHaveProperty("currency");
  });
});
