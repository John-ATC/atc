// #719 — the unsubscribe link in the abuse-state-transition email must be a
// signed token the unsubscribe handler accepts, for the admin it was sent to.
// (It used to be /email/unsubscribe?u=<admin id>: no such path, and the handler
// reads `token`, not `u`.)

import { beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_HMAC_KEY, expectLinkUnsubscribes } from "../helpers/unsubscribe-roundtrip";

const { mocks, TENANT_ID, ADMIN } = vi.hoisted(() => ({
  mocks: { sendEmailArgs: [] as Array<Record<string, unknown>> },
  TENANT_ID: "tenant-abuse-1",
  ADMIN: { id: "admin-1", email: "admin@tenant.example", display_name: "Ada" },
}));

vi.mock("@/lib/email/send", () => ({
  sendEmail: (args: Record<string, unknown>) => {
    mocks.sendEmailArgs.push(args);
    return Promise.resolve({ status: "sent" });
  },
  TENANT_BRANDING_COLUMNS: "tenant_id, email_send_pattern",
}));

vi.mock("@/lib/abuse/state-machine", () => ({
  dispatchPendingTransitionOutbox: vi.fn(),
  recoverPendingStateEvaluations: vi.fn(),
}));

vi.mock("@/lib/db/platform-admin-client", () => {
  const rows: Record<string, unknown> = {
    platform_settings: null,
    tenants: { id: TENANT_ID, legal_name: "Tenant Co", mailing_address: "1 Main St" },
    tenant_branding: { email_send_pattern: "platform_resend" },
    usage_limit_events: null,
  };
  const db = {
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      chain["select"] = () => chain;
      chain["eq"] = () => chain;
      chain["in"] = () => chain;
      chain["order"] = () => chain;
      chain["limit"] = () => (table === "users" ? Promise.resolve({ data: [ADMIN], error: null }) : chain);
      chain["maybeSingle"] = () => Promise.resolve({ data: rows[table] ?? null, error: null });
      return chain;
    },
  };
  return {
    withPlatformAdminAudit: (_opts: unknown, fn: (d: unknown) => Promise<unknown>) => fn(db),
  };
});

import { abuseStateTransitionNotify } from "@/inngest/abuse-state-transition-notify";

const run = (event: unknown) =>
  (abuseStateTransitionNotify as unknown as { fn: (a: { event: unknown }) => Promise<unknown> }).fn({ event });

describe("abuse-state-transition-notify — unsubscribe link (#719)", () => {
  beforeEach(() => {
    vi.stubEnv("INVITATION_TOKEN_HMAC_KEY", TEST_HMAC_KEY);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test");
    mocks.sendEmailArgs.length = 0;
  });

  it("sends a signed link that the unsubscribe handler accepts and records", async () => {
    await run({
      name: "abuse.state_transition",
      data: { tenant_id: TENANT_ID, dimension: "ai_cost", to_state: "warn", usage_event_id: "evt-1" },
    });

    expect(mocks.sendEmailArgs).toHaveLength(1);
    const html = String(mocks.sendEmailArgs[0]!["html"]);
    const href = /href="([^"]*unsubscribe[^"]*)"/.exec(html)?.[1]?.replace(/&amp;/g, "&");
    await expectLinkUnsubscribes(href, { email: ADMIN.email, tenantId: TENANT_ID, reason: "unsubscribe_all" });
  });

  it("falls back to the platform origin, never a relative link, when NEXT_PUBLIC_APP_URL is unset", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    delete process.env["NEXT_PUBLIC_APP_URL"];
    await run({
      name: "abuse.state_transition",
      data: { tenant_id: TENANT_ID, dimension: "ai_cost", to_state: "warn", usage_event_id: "evt-2" },
    });
    expect(mocks.sendEmailArgs).toHaveLength(1);
    const html = String(mocks.sendEmailArgs[0]!["html"]);
    const href = /href="([^"]*unsubscribe[^"]*)"/.exec(html)?.[1]?.replace(/&amp;/g, "&");
    expect(href).toMatch(/^https:\/\/app\.ai-travelconcierge\.com\/api\/email\/unsubscribe\?token=/);
  });
});
