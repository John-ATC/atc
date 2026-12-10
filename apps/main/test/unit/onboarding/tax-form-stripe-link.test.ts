// §15.6 — POST /api/onboarding/tax-form/stripe-link
//
// WHY: the tax-form account-link refresh_url/return_url must point at the
// tenant's own host, not a platform origin (issue #1132). Two branches matter:
// an existing Connect account (skip create) and a first-time account (create +
// persist via safeAwait) — both must still build the redirect from the request
// origin, and the create branch must surface a DB-write failure (D-094).
//
// This stage creates the same connected account as /api/onboarding/connect/link,
// so the STRIPE_CONNECT_ONBOARDING_ENABLED pause (§28.15 / #1668) must stop it too.

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  accountLinksCreate: vi.fn(async () => ({ url: "https://connect.stripe.com/setup/acct_1" })),
  accountsCreate: vi.fn(async () => ({ id: "acct_new" })),
  safeAwait: vi.fn(async () => undefined),
  state: { connectAccountId: "acct_1" as string | null },
}));

// Defaults to true (matches env.ts schema default); the gate test flips it.
const envFlags = vi.hoisted(() => ({ STRIPE_CONNECT_ONBOARDING_ENABLED: true }));
vi.mock("@/lib/env", () => ({ env: () => envFlags }));

vi.mock("@/lib/auth/assert-permission", () => ({
  assertPermission: vi.fn(async () => ({ ctx: { tenant_id: "t1" } })),
}));

vi.mock("@/lib/auth/respond", () => ({
  respondToAuthError: vi.fn((err: unknown) => Response.json({ error: String(err) }, { status: 401 })),
}));

vi.mock("stripe", () => ({
  default: vi.fn(function StripeConstructor() {
    return {
      accountLinks: { create: h.accountLinksCreate },
      accounts: { create: h.accountsCreate },
    };
  }),
}));

vi.mock("@/lib/db/service-role-client", () => ({
  createServiceRoleClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: { stripe_connect_account_id: h.state.connectAccountId, support_email: null, display_name: null },
            error: null,
          }),
        }),
      }),
    }),
  }),
}));

vi.mock("@/lib/db/tenant-client", () => ({ tenantClient: () => ({ from: () => ({ update: () => ({ eq: () => Promise.resolve({ error: null }) }) }) }) }));
vi.mock("@/lib/db/safe-mutation", () => ({ safeAwait: h.safeAwait }));

function postRequest(origin: string) {
  return new Request(`${origin}/api/onboarding/tax-form/stripe-link`, { method: "POST" });
}

describe("POST /api/onboarding/tax-form/stripe-link §15.6", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state.connectAccountId = "acct_1";
    process.env.STRIPE_SECRET_KEY = "sk_test_key";
    envFlags.STRIPE_CONNECT_ONBOARDING_ENABLED = true;
  });

  it("returns 403 connect_onboarding_disabled when the switch is off, before any Stripe call", async () => {
    // WHY: with onboarding paused, a tenant with no account yet (the create branch) must
    // not get a connected account through this route while connect/link refuses one.
    envFlags.STRIPE_CONNECT_ONBOARDING_ENABLED = false;
    h.state.connectAccountId = null;
    const { POST } = await import("@/app/api/onboarding/tax-form/stripe-link/route");
    const res = await POST(postRequest("https://lisa-travel.ai-travelconcierge.com"));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "connect_onboarding_disabled" });
    expect(h.accountsCreate).not.toHaveBeenCalled();
    expect(h.accountLinksCreate).not.toHaveBeenCalled();
    expect(h.safeAwait).not.toHaveBeenCalled();
  });

  it("refresh_url/return_url use the tenant request origin (subdomain)", async () => {
    const { POST } = await import("@/app/api/onboarding/tax-form/stripe-link/route");
    await POST(postRequest("https://lisa-travel.ai-travelconcierge.com"));
    expect(h.accountsCreate).not.toHaveBeenCalled();
    expect(h.safeAwait).not.toHaveBeenCalled();
    expect(h.accountLinksCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        refresh_url: "https://lisa-travel.ai-travelconcierge.com/onboarding/tax-form",
        return_url: "https://lisa-travel.ai-travelconcierge.com/onboarding/tax-form",
      }),
    );
  });

  it("first-time account: creates the Connect account, persists it via safeAwait, still redirects to the tenant origin", async () => {
    h.state.connectAccountId = null;
    const { POST } = await import("@/app/api/onboarding/tax-form/stripe-link/route");
    await POST(postRequest("https://book.lisatravel.com"));
    expect(h.accountsCreate).toHaveBeenCalledOnce();
    // The DB write of the new account id must go through safeAwait (D-094) — a
    // silent failure here would strand the tenant without a Connect account.
    expect(h.safeAwait).toHaveBeenCalledOnce();
    expect(h.accountLinksCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        account: "acct_new",
        return_url: "https://book.lisatravel.com/onboarding/tax-form",
      }),
    );
  });
});
