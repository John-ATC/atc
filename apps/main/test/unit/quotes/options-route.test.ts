// §38.3 / §21.10.1 — POST /api/quotes/:id/options.
//
// #1804: the #1742 price_kind/priced_at wiring only covered POST /api/quotes'
// single-option creation path. A quote built bare then priced entirely through
// this multi-option endpoint (§38's primary flow) never got its parent
// priced_at/price_kind stamped — quote-estimate-expiry-sweep's
// `.lt("priced_at", cutoff)` filter silently matched zero of these quotes
// (NULL < x is never true in SQL). This pins the fix: adding a priced option
// to a not-yet-priced quote stamps the parent; adding one to an already-priced
// quote leaves the existing priced_at freshness window untouched.
//
// The option is written against the quote id in the path, and the foreign key
// only requires that SOME quote has that id. The quote is therefore resolved in
// the caller's tenant first: absent → 404 and nothing is read or inserted.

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
vi.mock("@/lib/db/service-role-client", () => ({ createServiceRoleClient: vi.fn(() => ({})) }));
vi.mock("@/lib/quotes/tier-gate", () => ({ getMaxOptionsForTenant: vi.fn() }));
vi.mock("@/lib/canonical/resolve-canonical", () => ({
  resolveCanonical: vi.fn().mockResolvedValue({ matched: false }),
}));

import { POST } from "@/app/api/quotes/[id]/options/route";
import { getMaxOptionsForTenant } from "@/lib/quotes/tier-gate";

const TENANT_ID = "11111111-2222-3333-4444-555555555555";
const QUOTE_ID = "99999999-8888-7777-6666-555555555555";

function makeDb(opts: {
  quotePricedAt: string | null;
  onQuoteUpdate: (payload: Record<string, unknown>) => void;
  onOptionInsert?: (payload: Record<string, unknown>) => void;
  updateResult?: { data: null; error: { message: string } | null };
  // The tenant-scoped "is this quote ours" lookup. Defaults to found.
  quoteLookup?: { data: { id: string } | null; error: { message: string } | null };
  onQuoteLookup?: (col: string, val: unknown) => void;
  onOptionRead?: () => void;
}) {
  return {
    from(table: string) {
      if (table === "quote_options") {
        return {
          select: () => {
            opts.onOptionRead?.();
            return { eq: () => Promise.resolve({ data: [], error: null }) };
          },
          insert: (payload: Record<string, unknown>) => {
            opts.onOptionInsert?.(payload);
            return {
              select: () => ({
                single: () => Promise.resolve({ data: { id: "opt-1", ...payload }, error: null }),
              }),
            };
          },
        };
      }
      if (table === "quotes") {
        const selectChain: Record<string, unknown> = {};
        selectChain.eq = (col: string, val: unknown) => {
          opts.onQuoteLookup?.(col, val);
          return selectChain;
        };
        selectChain.maybeSingle = () =>
          Promise.resolve(opts.quoteLookup ?? { data: { id: QUOTE_ID }, error: null });
        selectChain.single = () => Promise.resolve({ data: { priced_at: opts.quotePricedAt }, error: null });

        const updateChain: Record<string, unknown> = {};
        updateChain.eq = () => updateChain;
        updateChain.is = () => updateChain;
        updateChain.then = (resolve: (v: { data: null; error: unknown }) => unknown) =>
          Promise.resolve(opts.updateResult ?? { data: null, error: null }).then(resolve);

        return {
          select: () => selectChain,
          update: (payload: Record<string, unknown>) => {
            opts.onQuoteUpdate(payload);
            return updateChain;
          },
        };
      }
      throw new Error(`unexpected table: ${table}`);
    },
  };
}

function req(body: Record<string, unknown>): Request {
  return new Request(`https://tenant.example.com/api/quotes/${QUOTE_ID}/options`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getMaxOptionsForTenant).mockResolvedValue(5);
  mocks.assertPermission.mockResolvedValue({
    ctx: { tenant_id: TENANT_ID, source: { kind: "http_request", user_id: "u1" } },
    user: { id: "u1", auth_user_id: "auth-1", tenant_id: TENANT_ID, status: "active", role: "agent" },
  });
});

describe("POST /api/quotes/:id/options — price_kind evaluation (#1804)", () => {
  it("stamps the parent quote's priced_at/price_kind when a priced option is added to an unpriced quote", async () => {
    let updated: Record<string, unknown> = {};
    const db = makeDb({ quotePricedAt: null, onQuoteUpdate: (p) => { updated = p; } });
    mocks.tenantClient.mockReturnValue(db);

    const res = await POST(req({ total_amount_cents: 250000, cruise_line: "Royal" }), {
      params: Promise.resolve({ id: QUOTE_ID }),
    });

    expect(res.status).toBe(201);
    expect(updated.price_kind).toBe("estimate");
    expect(typeof updated.priced_at).toBe("string");
    expect(Number.isNaN(Date.parse(updated.priced_at as string))).toBe(false);
  });

  it("does not re-stamp a quote that already has priced_at", async () => {
    let updateCalled = false;
    const db = makeDb({ quotePricedAt: "2026-01-01T00:00:00.000Z", onQuoteUpdate: () => { updateCalled = true; } });
    mocks.tenantClient.mockReturnValue(db);

    const res = await POST(req({ total_amount_cents: 250000 }), {
      params: Promise.resolve({ id: QUOTE_ID }),
    });

    expect(res.status).toBe(201);
    expect(updateCalled).toBe(false);
  });

  it("leaves the parent quote untouched when the new option carries no price", async () => {
    let updateCalled = false;
    const db = makeDb({ quotePricedAt: null, onQuoteUpdate: () => { updateCalled = true; } });
    mocks.tenantClient.mockReturnValue(db);

    const res = await POST(req({ cruise_line: "Royal" }), {
      params: Promise.resolve({ id: QUOTE_ID }),
    });

    expect(res.status).toBe(201);
    expect(updateCalled).toBe(false);
  });

  it("still returns 201 with the option row when the priced_at stamp update fails (audit blocker fix)", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = makeDb({
      quotePricedAt: null,
      onQuoteUpdate: () => {},
      updateResult: { data: null, error: { message: "connection reset" } },
    });
    mocks.tenantClient.mockReturnValue(db);

    const res = await POST(req({ total_amount_cents: 250000, cruise_line: "Royal" }), {
      params: Promise.resolve({ id: QUOTE_ID }),
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.id).toBe("opt-1");
    expect(consoleErrorSpy).toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });

  it("still returns 201 with no error when the stamp update races and matches zero rows (CAS)", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = makeDb({
      quotePricedAt: null,
      onQuoteUpdate: () => {},
      updateResult: { data: null, error: null },
    });
    mocks.tenantClient.mockReturnValue(db);

    const res = await POST(req({ total_amount_cents: 250000, cruise_line: "Royal" }), {
      params: Promise.resolve({ id: QUOTE_ID }),
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.id).toBe("opt-1");
    expect(consoleErrorSpy).not.toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });
});

describe("POST /api/quotes/:id/options — quote must be in the caller's tenant", () => {
  it("returns 404 quote_not_found and inserts no option when the quote is not in the caller's tenant", async () => {
    // WHY: without this check a caller could attach an option (stamped with their own
    // tenant_id) to another tenant's quote id. The body is a valid priced option, so a
    // route that skips the lookup inserts it and answers 201.
    const writes: string[] = [];
    const lookups: Array<[string, unknown]> = [];
    let optionReads = 0;
    mocks.tenantClient.mockReturnValue(
      makeDb({
        quotePricedAt: null,
        quoteLookup: { data: null, error: null },
        onQuoteLookup: (col, val) => lookups.push([col, val]),
        onOptionRead: () => { optionReads += 1; },
        onQuoteUpdate: () => writes.push("quotes.update"),
        onOptionInsert: () => writes.push("quote_options.insert"),
      }),
    );

    const res = await POST(req({ total_amount_cents: 250000, cruise_line: "Royal" }), {
      params: Promise.resolve({ id: QUOTE_ID }),
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "quote_not_found" });
    expect(lookups).toEqual([["id", QUOTE_ID]]);
    expect(writes).toEqual([]);
    // Refused before the tier-cap read: nothing about the foreign quote is counted either.
    expect(getMaxOptionsForTenant).not.toHaveBeenCalled();
    expect(optionReads).toBe(0);
  });

  it("returns 500 and inserts no option when the quote lookup errors", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const writes: string[] = [];
    mocks.tenantClient.mockReturnValue(
      makeDb({
        quotePricedAt: null,
        quoteLookup: { data: null, error: { message: "connection reset" } },
        onQuoteUpdate: () => writes.push("quotes.update"),
        onOptionInsert: () => writes.push("quote_options.insert"),
      }),
    );

    const res = await POST(req({ total_amount_cents: 250000 }), {
      params: Promise.resolve({ id: QUOTE_ID }),
    });

    expect(res.status).toBe(500);
    expect(writes).toEqual([]);
    expect(getMaxOptionsForTenant).not.toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });
});

// #616 — only 2-decimal currencies are accepted (a /100 display path would
// render JPY 1000 as 10.00); a rejected currency must stop before any write.
describe("POST /api/quotes/:id/options — currency guard (#616)", () => {
  it.each(["JPY", "KWD", "ZZZ"])("returns 400 and writes nothing for currency %s", async (currency) => {
    const writes: string[] = [];
    mocks.tenantClient.mockReturnValue(
      makeDb({
        quotePricedAt: null,
        onQuoteUpdate: () => writes.push("quotes.update"),
        onOptionInsert: () => writes.push("quote_options.insert"),
      }),
    );

    const res = await POST(req({ total_amount_cents: 250000, currency }), {
      params: Promise.resolve({ id: QUOTE_ID }),
    });

    expect(res.status).toBe(400);
    expect(JSON.stringify((await res.json()).details)).toContain("currency");
    expect(writes).toEqual([]);
  });

  it("stores an accepted currency in its canonical uppercase form", async () => {
    let option: Record<string, unknown> = {};
    mocks.tenantClient.mockReturnValue(
      makeDb({ quotePricedAt: null, onQuoteUpdate: () => {}, onOptionInsert: (p) => { option = p; } }),
    );

    const res = await POST(req({ total_amount_cents: 250000, currency: "huf" }), {
      params: Promise.resolve({ id: QUOTE_ID }),
    });

    expect(res.status).toBe(201);
    expect(option.currency).toBe("HUF");
  });
});
