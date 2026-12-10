// §38 / §21.10.1 — PATCH /api/quote-options/:id.
//
// #1804: re-pricing an option (total_amount_cents changes) must re-stamp the
// parent quote's priced_at/price_kind, mirroring the POST
// /api/quotes/:id/options wiring — otherwise a quote priced through this
// endpoint never has quote-estimate-expiry-sweep's `.lt("priced_at", cutoff)`
// filter match it. Unlike option creation, a re-price always re-stamps: the
// §21.10.1 freshness window tracks the most recent pricing action.
//
// An option id that is not in the caller's tenant updates zero rows: that is a
// 404, not a 500, and the parent-quote re-stamp must not run for it.

import { describe, it, expect, vi, beforeEach } from "vitest";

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
vi.mock("@/lib/canonical/resolve-canonical", () => ({
  resolveCanonical: vi.fn().mockResolvedValue({ matched: false }),
}));

import { PATCH } from "@/app/api/quote-options/[id]/route";

const TENANT_ID = "11111111-2222-3333-4444-555555555555";
const OPTION_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const QUOTE_ID = "99999999-8888-7777-6666-555555555555";

function makeDb(
  onQuoteUpdate: (payload: Record<string, unknown>) => void,
  updateResult?: { data: null; error: { message: string } | null },
  onOptionUpdate: (payload: Record<string, unknown>) => void = () => {},
  optionFound = true,
) {
  return {
    from(table: string) {
      if (table === "quote_options") {
        return {
          update: (payload: Record<string, unknown>) => {
            onOptionUpdate(payload);
            return {
              eq: () => ({
                // Models PostgREST on an update that matched zero rows: .single() is an
                // error (PGRST116), .maybeSingle() is a null row.
                select: () => ({
                  single: () =>
                    Promise.resolve(
                      optionFound
                        ? { data: { id: OPTION_ID, quote_id: QUOTE_ID, ...payload }, error: null }
                        : { data: null, error: { code: "PGRST116", message: "0 rows" } },
                    ),
                  maybeSingle: () =>
                    Promise.resolve({
                      data: optionFound ? { id: OPTION_ID, quote_id: QUOTE_ID, ...payload } : null,
                      error: null,
                    }),
                }),
              }),
            };
          },
        };
      }
      if (table === "quotes") {
        return {
          update: (payload: Record<string, unknown>) => {
            onQuoteUpdate(payload);
            const updateChain: Record<string, unknown> = {};
            updateChain.eq = () => updateChain;
            updateChain.then = (resolve: (v: { data: null; error: unknown }) => unknown) =>
              Promise.resolve(updateResult ?? { data: null, error: null }).then(resolve);
            return updateChain;
          },
        };
      }
      throw new Error(`unexpected table: ${table}`);
    },
  };
}

function req(body: Record<string, unknown>): Request {
  return new Request(`https://tenant.example.com/api/quote-options/${OPTION_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertPermission.mockResolvedValue({
    ctx: { tenant_id: TENANT_ID, source: { kind: "http_request", user_id: "u1" } },
    user: { id: "u1", auth_user_id: "auth-1", tenant_id: TENANT_ID, status: "active", role: "agent" },
  });
});

describe("PATCH /api/quote-options/:id — re-stamps parent quote price_kind (#1804)", () => {
  it("re-stamps the parent quote's priced_at/price_kind when total_amount_cents changes", async () => {
    let updated: Record<string, unknown> = {};
    const db = makeDb((p) => { updated = p; });
    mocks.tenantClient.mockReturnValue(db);

    const res = await PATCH(req({ total_amount_cents: 300000 }), {
      params: Promise.resolve({ id: OPTION_ID }),
    });

    expect(res.status).toBe(200);
    expect(updated.price_kind).toBe("estimate");
    expect(typeof updated.priced_at).toBe("string");
    expect(Number.isNaN(Date.parse(updated.priced_at as string))).toBe(false);
  });

  it("leaves the parent quote untouched when the patch doesn't touch pricing", async () => {
    let updateCalled = false;
    const db = makeDb(() => { updateCalled = true; });
    mocks.tenantClient.mockReturnValue(db);

    const res = await PATCH(req({ cabin_category: "Balcony" }), {
      params: Promise.resolve({ id: OPTION_ID }),
    });

    expect(res.status).toBe(200);
    expect(updateCalled).toBe(false);
  });

  it("still returns 200 with the option row when the priced_at stamp update fails (round-2 audit blocker)", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = makeDb(() => {}, { data: null, error: { message: "connection reset" } });
    mocks.tenantClient.mockReturnValue(db);

    const res = await PATCH(req({ total_amount_cents: 300000 }), {
      params: Promise.resolve({ id: OPTION_ID }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(OPTION_ID);
    expect(consoleErrorSpy).toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });
});

describe("PATCH /api/quote-options/:id — option not in the caller's tenant", () => {
  it("returns 404 not_found and does not re-stamp any quote when no option row was updated", async () => {
    // WHY: the tenant client scopes the update, so another tenant's option id matches
    // nothing. The patch carries a price so that a route which carried on past the missing
    // row would reach the re-stamp.
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const writes: string[] = [];
    mocks.tenantClient.mockReturnValue(
      makeDb(() => writes.push("quotes.update"), undefined, () => writes.push("quote_options.update"), false),
    );

    const res = await PATCH(req({ total_amount_cents: 300000 }), {
      params: Promise.resolve({ id: OPTION_ID }),
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
    expect(writes).toEqual(["quote_options.update"]);
    consoleErrorSpy.mockRestore();
  });
});

// #616 — only 2-decimal currencies are accepted (a /100 display path would
// render JPY 1000 as 10.00); a rejected currency must stop before any write.
describe("PATCH /api/quote-options/:id — currency guard (#616)", () => {
  it.each(["JPY", "KWD", "ZZZ"])("returns 400 and updates nothing for currency %s", async (currency) => {
    const writes: string[] = [];
    mocks.tenantClient.mockReturnValue(
      makeDb(() => writes.push("quotes.update"), undefined, () => writes.push("quote_options.update")),
    );

    const res = await PATCH(req({ total_amount_cents: 300000, currency }), {
      params: Promise.resolve({ id: OPTION_ID }),
    });

    expect(res.status).toBe(400);
    expect(JSON.stringify((await res.json()).details)).toContain("currency");
    expect(writes).toEqual([]);
  });

  it("stores an accepted currency in its canonical uppercase form", async () => {
    let option: Record<string, unknown> = {};
    mocks.tenantClient.mockReturnValue(makeDb(() => {}, undefined, (p) => { option = p; }));

    const res = await PATCH(req({ currency: "pkr" }), { params: Promise.resolve({ id: OPTION_ID }) });

    expect(res.status).toBe(200);
    expect(option.currency).toBe("PKR");
  });

  it("still succeeds when currency is omitted", async () => {
    let option: Record<string, unknown> | null = null;
    mocks.tenantClient.mockReturnValue(makeDb(() => {}, undefined, (p) => { option = p; }));

    const res = await PATCH(req({ cabin_category: "Balcony" }), { params: Promise.resolve({ id: OPTION_ID }) });

    expect(res.status).toBe(200);
    expect(option).not.toBeNull();
    expect(option).not.toHaveProperty("currency");
  });
});
