import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildUnsubscribeUrl } from "@/lib/email/unsubscribe-url";
import { TEST_HMAC_KEY } from "../helpers/unsubscribe-roundtrip";

const ARGS = { email: "a@example.com", tenantId: "t1", category: "marketing" };

describe("buildUnsubscribeUrl base URL (#719)", () => {
  beforeEach(() => {
    vi.stubEnv("INVITATION_TOKEN_HMAC_KEY", TEST_HMAC_KEY);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("builds an absolute link from an absolute base, ignoring a trailing slash", async () => {
    const url = new URL(await buildUnsubscribeUrl({ ...ARGS, baseUrl: "https://app.example.com/" }));
    expect(url.origin).toBe("https://app.example.com");
    expect(url.pathname).toBe("/api/email/unsubscribe");
  });

  it.each(["", "/", "app.example.com", "/relative"])("rejects base %j rather than emailing a relative link", async (baseUrl) => {
    await expect(buildUnsubscribeUrl({ ...ARGS, baseUrl })).rejects.toThrow(/absolute/);
  });
});
