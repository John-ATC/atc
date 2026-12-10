// §40.5 — GET + POST /api/bookings/[id]/line-items.
//
// Covers: auth gate, tier gate (POST only), schema validation, item-type
// validation, happy-path list, and happy-path create → 201.
// GET resolves the booking in the caller's tenant first (404 when absent);
// POST has tier + validate layers.

import { describe, it, expect, vi, beforeEach } from "vitest";

const TENANT_ID = "11111111-2222-3333-4444-555555555555";
const BOOKING_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const USER_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

const mocks = vi.hoisted(() => ({
  assertPermission: vi.fn(),
  lineItemsGate: vi.fn(),
  from: vi.fn(),
  bookingEq: vi.fn(),
  bookingMaybeSingle: vi.fn(),
  lineItemsList: vi.fn(),
  lineItemsInsert: vi.fn(),
  lineItemsInsertSingle: vi.fn(),
}));

vi.mock("@/lib/auth/assert-permission", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/assert-permission")>(
    "@/lib/auth/assert-permission",
  );
  return { ...actual, assertPermission: mocks.assertPermission };
});

vi.mock("@/lib/line-items/tier-gate", () => ({
  assertLineItemsAvailable: mocks.lineItemsGate,
}));

vi.mock("@/lib/db/tenant-client", () => ({
  tenantClient: () => ({
    from: (table: string) => {
      mocks.from(table);
      if (table === "bookings") {
        return {
          select: () => ({
            eq: (col: string, val: unknown) => {
              mocks.bookingEq(col, val);
              return { maybeSingle: mocks.bookingMaybeSingle };
            },
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            order: () => ({
              limit: (n: number) => mocks.lineItemsList(n),
            }),
          }),
        }),
        // Capture insert row so tests can assert the computed include_in_itinerary value.
        insert: (row: unknown) => {
          mocks.lineItemsInsert(row);
          return { select: () => ({ single: mocks.lineItemsInsertSingle }) };
        },
      };
    },
  }),
}));

vi.mock("@/lib/db/service-role-client", () => ({
  createServiceRoleClient: () => ({}),
}));

import { GET, POST } from "@/app/api/bookings/[id]/line-items/route";

const PARAMS = { params: Promise.resolve({ id: BOOKING_ID }) };

function makeGetReq(): Request {
  return new Request(`https://example.com/api/bookings/${BOOKING_ID}/line-items`, { method: "GET" });
}

function makePostReq(body: unknown = VALID_BODY): Request {
  return new Request(`https://example.com/api/bookings/${BOOKING_ID}/line-items`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const VALID_BODY = {
  item_type: "flight",
  description: "Return flight SYD-BCN",
  customer_cost_cents: 120000,
};

const CREATED_ITEM = {
  id: "li-001",
  tenant_id: TENANT_ID,
  booking_id: BOOKING_ID,
  item_type: "flight",
  description: "Return flight SYD-BCN",
  customer_cost_cents: 120000,
  status: "planned",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});

  mocks.assertPermission.mockResolvedValue({
    ctx: { tenant_id: TENANT_ID },
    user: { id: USER_ID },
  });
  mocks.lineItemsGate.mockResolvedValue({ ok: true });
  mocks.bookingMaybeSingle.mockResolvedValue({ data: { id: BOOKING_ID }, error: null });
  mocks.lineItemsList.mockResolvedValue({ data: [], count: 0, error: null });
  mocks.lineItemsInsert.mockImplementation(() => {});
  mocks.lineItemsInsertSingle.mockResolvedValue({ data: CREATED_ITEM, error: null });
});

describe("GET /api/bookings/[id]/line-items — auth gate", () => {
  it("returns 401 when assertPermission throws", async () => {
    mocks.assertPermission.mockRejectedValue(new Error("assertPermission: missing Authorization Bearer token"));
    const res = await GET(makeGetReq(), PARAMS);
    expect(res.status).toBe(401);
  });
});

describe("GET /api/bookings/[id]/line-items — booking scope check", () => {
  it("looks the booking up by the id in the path, through the tenant client", async () => {
    await GET(makeGetReq(), PARAMS);
    expect(mocks.from).toHaveBeenCalledWith("bookings");
    expect(mocks.bookingEq).toHaveBeenCalledWith("id", BOOKING_ID);
  });

  it("returns 404 and never reads booking_line_items when the booking is not in the caller's tenant", async () => {
    // WHY: "200 { items: [] }" would tell a caller that another tenant's booking id is a
    // booking of theirs that simply has no line items.
    mocks.bookingMaybeSingle.mockResolvedValue({ data: null, error: null });
    const res = await GET(makeGetReq(), PARAMS);
    expect(res.status).toBe(404);
    expect((await res.json() as { error: string }).error).toBe("booking_not_found");
    expect(mocks.from).not.toHaveBeenCalledWith("booking_line_items");
    expect(mocks.lineItemsList).not.toHaveBeenCalled();
  });

  it("returns 500 and never reads booking_line_items when the booking lookup errors", async () => {
    mocks.bookingMaybeSingle.mockResolvedValue({ data: null, error: { message: "connection failed" } });
    const res = await GET(makeGetReq(), PARAMS);
    expect(res.status).toBe(500);
    expect(mocks.lineItemsList).not.toHaveBeenCalled();
  });
});

describe("GET /api/bookings/[id]/line-items — list", () => {
  it("returns { items: [], total: 0 } when there are no line items", async () => {
    const res = await GET(makeGetReq(), PARAMS);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], total: 0 });
  });

  it("returns line items in the list", async () => {
    mocks.lineItemsList.mockResolvedValue({ data: [CREATED_ITEM], count: 1, error: null });
    const res = await GET(makeGetReq(), PARAMS);
    expect(res.status).toBe(200);
    const body = await res.json() as { items: unknown[] };
    expect(body.items).toHaveLength(1);
  });

  it("#1788 — caps the query at 500 rows so a booking that has accumulated many line items over its lifetime can't silently return an incomplete list past PostgREST's row cap", async () => {
    await GET(makeGetReq(), PARAMS);
    expect(mocks.lineItemsList).toHaveBeenCalledWith(500);
  });

  it("passes through the exact-count total so a capped response is detectable (matches /api/line-items and /api/crm/contacts)", async () => {
    // Total (1200) exceeding the returned page (500 rows) is exactly the
    // signal a caller needs to know the list was truncated at the cap.
    mocks.lineItemsList.mockResolvedValue({
      data: Array(500).fill(CREATED_ITEM),
      count: 1200,
      error: null,
    });
    const res = await GET(makeGetReq(), PARAMS);
    const body = await res.json() as { items: unknown[]; total: number };
    expect(body.items).toHaveLength(500);
    expect(body.total).toBe(1200);
  });
});

describe("POST /api/bookings/[id]/line-items — auth gate", () => {
  it("returns 401 when assertPermission throws", async () => {
    mocks.assertPermission.mockRejectedValue(new Error("assertPermission: missing Authorization Bearer token"));
    const res = await POST(makePostReq(), PARAMS);
    expect(res.status).toBe(401);
  });
});

describe("POST /api/bookings/[id]/line-items — tier gate", () => {
  it("returns 403 when line-items tier gate is blocked", async () => {
    mocks.lineItemsGate.mockResolvedValue({ ok: false, reason: "feature_not_in_tier" });
    const res = await POST(makePostReq(), PARAMS);
    expect(res.status).toBe(403);
    expect((await res.json() as { error: string }).error).toBe("feature_not_in_tier");
  });
});

describe("POST /api/bookings/[id]/line-items — booking scope check", () => {
  // WHY: booking_id is only a foreign key, so without the lookup a caller could attach a line
  // item to a booking id that is not visible to their tenant.
  it("looks the booking up by the id in the path, through the tenant client, before inserting", async () => {
    const res = await POST(makePostReq(), PARAMS);
    expect(res.status).toBe(201);
    expect(mocks.bookingEq).toHaveBeenCalledWith("id", BOOKING_ID);
    expect(mocks.bookingMaybeSingle.mock.invocationCallOrder[0]!).toBeLessThan(
      mocks.lineItemsInsert.mock.invocationCallOrder[0]!,
    );
  });

  it("returns 404 booking_not_found and inserts nothing when the booking lookup returns no row", async () => {
    mocks.bookingMaybeSingle.mockResolvedValue({ data: null, error: null });
    const res = await POST(makePostReq(), PARAMS);
    expect(res.status).toBe(404);
    expect((await res.json() as { error: string }).error).toBe("booking_not_found");
    expect(mocks.from).not.toHaveBeenCalledWith("booking_line_items");
    expect(mocks.lineItemsInsert).not.toHaveBeenCalled();
  });

  it("returns 500 and inserts nothing when the booking lookup errors", async () => {
    mocks.bookingMaybeSingle.mockResolvedValue({ data: null, error: { message: "connection failed" } });
    const res = await POST(makePostReq(), PARAMS);
    expect(res.status).toBe(500);
    expect(mocks.lineItemsInsert).not.toHaveBeenCalled();
  });
});

describe("POST /api/bookings/[id]/line-items — schema validation", () => {
  it("returns 400 when description is missing", async () => {
    const res = await POST(makePostReq({ item_type: "flight", customer_cost_cents: 100 }), PARAMS);
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toBe("invalid_body");
  });

  it("returns 400 when item_type is not a valid enum value", async () => {
    const res = await POST(makePostReq({ ...VALID_BODY, item_type: "yacht" }), PARAMS);
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toBe("invalid_body");
  });

  it("returns 400 when customer_cost_cents is negative", async () => {
    const res = await POST(makePostReq({ ...VALID_BODY, customer_cost_cents: -1 }), PARAMS);
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toBe("invalid_body");
  });

  it("returns 400 when customer_cost_cents is missing", async () => {
    const res = await POST(makePostReq({ item_type: "hotel", description: "Hotel night" }), PARAMS);
    expect(res.status).toBe(400);
  });
});

describe("POST /api/bookings/[id]/line-items — happy path", () => {
  it("creates line item and returns 201", async () => {
    const res = await POST(makePostReq(), PARAMS);
    expect(res.status).toBe(201);
    const body = await res.json() as { id: string; item_type: string };
    expect(body.id).toBe("li-001");
    expect(body.item_type).toBe("flight");
  });

  it("§40.6 — 'other' item_type defaults include_in_itinerary:false unless caller overrides", async () => {
    // A mutant flipping `item_type !== "other"` to `item_type === "other"` would
    // insert include_in_itinerary:true. This assertion catches that mutation.
    const res = await POST(
      makePostReq({ item_type: "other", description: "Misc charge", customer_cost_cents: 500 }),
      PARAMS,
    );
    expect(res.status).toBe(201);
    expect(mocks.lineItemsInsert).toHaveBeenCalledWith(
      expect.objectContaining({ include_in_itinerary: false }),
    );
  });

  it("non-'other' item_type defaults include_in_itinerary:true", async () => {
    // Inverse of the §40.6 gate: non-'other' types should be included by default.
    const res = await POST(makePostReq({ ...VALID_BODY, item_type: "hotel", description: "Hotel" }), PARAMS);
    expect(res.status).toBe(201);
    expect(mocks.lineItemsInsert).toHaveBeenCalledWith(
      expect.objectContaining({ include_in_itinerary: true }),
    );
  });
});

// #616 — only 2-decimal currencies are accepted (a /100 display path would
// render JPY 1000 as 10.00); a rejected currency must stop before the insert.
describe("POST /api/bookings/[id]/line-items — currency guard (#616)", () => {
  it.each(["JPY", "KWD", "ZZZ"])("returns 400 and inserts nothing for currency %s", async (currency) => {
    const res = await POST(makePostReq({ ...VALID_BODY, currency }), PARAMS);

    expect(res.status).toBe(400);
    expect(JSON.stringify((await res.json() as { details: unknown }).details)).toContain("currency");
    expect(mocks.lineItemsInsert).not.toHaveBeenCalled();
  });

  it("stores an accepted currency in its canonical uppercase form", async () => {
    const res = await POST(makePostReq({ ...VALID_BODY, currency: "cop" }), PARAMS);

    expect(res.status).toBe(201);
    expect(mocks.lineItemsInsert).toHaveBeenCalledWith(expect.objectContaining({ currency: "COP" }));
  });

  it("still succeeds when currency is omitted (no currency key inserted)", async () => {
    const res = await POST(makePostReq(), PARAMS);

    expect(res.status).toBe(201);
    expect(mocks.lineItemsInsert.mock.calls[0]![0]).not.toHaveProperty("currency");
  });
});
