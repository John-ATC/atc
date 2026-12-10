// #616 — PATCH /api/line-items/:id writes booking_line_items.currency; only
// 2-decimal currencies are accepted (JPY 1000 would render as 10.00), so a
// rejected currency must stop before the update.

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  assertPermission: vi.fn(),
  tenantClient: vi.fn(),
}));

vi.mock("@/lib/auth/assert-permission", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/assert-permission")>(
    "@/lib/auth/assert-permission",
  );
  return { ...actual, assertPermission: mocks.assertPermission };
});
vi.mock("@/lib/db/tenant-client", () => ({ tenantClient: mocks.tenantClient }));

import { PATCH } from "@/app/api/line-items/[id]/route";

const LINE_ITEM_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const updateSpy = vi.fn();

function makeDb() {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              item_type: "other",
              customer_cost_cents: 1000,
              commissionable: false,
              commission_rate: null,
              start_date: null,
              end_date: null,
              item_details: null,
            },
            error: null,
          }),
        }),
      }),
      update: (payload: Record<string, unknown>) => {
        updateSpy(payload);
        return {
          eq: () => ({
            select: () => ({ single: async () => ({ data: { id: LINE_ITEM_ID, ...payload }, error: null }) }),
          }),
        };
      },
    }),
  };
}

function req(body: Record<string, unknown>): Request {
  return new Request(`https://example.com/api/line-items/${LINE_ITEM_ID}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const params = { params: Promise.resolve({ id: LINE_ITEM_ID }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertPermission.mockResolvedValue({ ctx: { tenant_id: "t-1" }, user: { id: "u1" } });
  mocks.tenantClient.mockReturnValue(makeDb());
});

describe("PATCH /api/line-items/:id — currency guard (#616)", () => {
  it.each(["JPY", "KWD", "ZZZ"])("returns 400 and updates nothing for currency %s", async (currency) => {
    const res = await PATCH(req({ description: "x", currency }), params);

    expect(res.status).toBe(400);
    expect(JSON.stringify((await res.json()).details)).toContain("currency");
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("stores an accepted currency in its canonical uppercase form", async () => {
    const res = await PATCH(req({ currency: "pkr" }), params);

    expect(res.status).toBe(200);
    expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({ currency: "PKR" }));
  });

  it("still succeeds when currency is omitted (no currency key written)", async () => {
    const res = await PATCH(req({ description: "Updated" }), params);

    expect(res.status).toBe(200);
    expect(updateSpy.mock.calls[0]![0]).not.toHaveProperty("currency");
  });
});
