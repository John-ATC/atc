import { beforeEach, describe, expect, it } from "vitest";
import { buildUnsubscribeUrl } from "@/lib/email/unsubscribe-url";

const ARGS = { email: "a@example.com", tenantId: "t1", category: "marketing" };

describe("buildUnsubscribeUrl base URL (#719)", () => {
  beforeEach(() => {
    process.env.INVITATION_TOKEN_HMAC_KEY = "url-key-0123456789abcdef0123456789";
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
