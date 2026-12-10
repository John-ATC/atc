// #616 — POST /api/reports/campaigns writes campaigns.currency; only 2-decimal
// currencies may be stored, so a rejected one must 400 before the insert.

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  assertPermission: vi.fn(),
  tenantClient: vi.fn(),
}));

vi.mock("@/lib/auth/assert-permission", () => ({ assertPermission: mocks.assertPermission }));
vi.mock("@/lib/db/tenant-client", () => ({ tenantClient: mocks.tenantClient }));
vi.mock("@/lib/db/service-role-client", () => ({ createServiceRoleClient: vi.fn(() => ({})) }));
vi.mock("@/lib/reporting/tier-gate", () => ({ assertReportsAccessible: vi.fn().mockResolvedValue({ ok: true }) }));
vi.mock("@/lib/auth/respond", () => ({
  respondToAuthError: () => Response.json({ error: "auth" }, { status: 401 }),
}));

import { POST } from "@/app/api/reports/campaigns/route";

const insertSpy = vi.fn();

function req(body: Record<string, unknown>): Request {
  return new Request("http://localhost/api/reports/campaigns", { method: "POST", body: JSON.stringify(body) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertPermission.mockResolvedValue({ ctx: { tenant_id: "t-1" } });
  mocks.tenantClient.mockReturnValue({
    from: () => ({
      insert: (payload: Record<string, unknown>) => {
        insertSpy(payload);
        return { select: () => ({ single: async () => ({ data: { id: "c-1", ...payload }, error: null }) }) };
      },
    }),
  });
});

describe("POST /api/reports/campaigns — currency guard (#616)", () => {
  it.each(["JPY", "KWD", "ZZZ"])("returns 400 and inserts nothing for currency %s", async (currency) => {
    const res = await POST(req({ utm_campaign: "spring", currency }));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_currency");
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it("stores an accepted currency in canonical uppercase", async () => {
    const res = await POST(req({ utm_campaign: "spring", currency: "idr" }));

    expect(res.status).toBe(201);
    expect(insertSpy).toHaveBeenCalledWith(expect.objectContaining({ currency: "IDR" }));
  });

  it("still defaults to USD when currency is omitted", async () => {
    const res = await POST(req({ utm_campaign: "spring" }));

    expect(res.status).toBe(201);
    expect(insertSpy).toHaveBeenCalledWith(expect.objectContaining({ currency: "USD" }));
  });
});
