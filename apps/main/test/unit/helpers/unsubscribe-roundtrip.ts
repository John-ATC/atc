// #719 — shared assertion: an unsubscribe link taken from a rendered email must
// reach the real handler and record the suppression it was signed for.
//
// The handler lives at app/api/email/unsubscribe/route.ts, so the link's path
// has to be exactly /api/email/unsubscribe (Next maps the file to that path;
// there is no page, rewrite or alias for any other path). The handler is then
// called with the link's own query string and must redirect to
// /email/unsubscribe-confirmed after upserting an email_suppressions row with
// the reason the sender's category maps to.

import { expect, vi } from "vitest";

export const TEST_HMAC_KEY = "test-hmac-key-32-bytes-long-pad!!";

export async function expectLinkUnsubscribes(
  link: unknown,
  expected: {
    email: string;
    tenantId: string;
    // The suppression the sender's category must produce, e.g. a marketing
    // sender must write unsubscribe_marketing, not the all-mail row.
    reason: "unsubscribe_all" | "unsubscribe_marketing" | "unsubscribe_travel_news";
  },
): Promise<void> {
  expect(typeof link).toBe("string");
  const url = new URL(link as string);
  expect(url.pathname).toBe("/api/email/unsubscribe");
  expect([...url.searchParams.keys()]).toEqual(["token"]);

  // Spy on the service-role client the handler reads at call time instead of
  // re-mocking the module, so the calling test file's own mocks stay intact.
  const upsert = vi.fn().mockResolvedValue({ data: null, error: null });
  const serviceRole = await import("@/lib/db/service-role-client");
  const spy = vi
    .spyOn(serviceRole, "createServiceRoleClient")
    .mockReturnValue({ from: () => ({ upsert }) } as never);
  try {
    const { GET } = await import("@/app/api/email/unsubscribe/route");
    const response = await GET(new Request(url));
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe("/email/unsubscribe-confirmed");
  } finally {
    spy.mockRestore();
  }
  expect(upsert).toHaveBeenCalledTimes(1);
  expect(upsert.mock.calls[0]![0]).toMatchObject({
    tenant_id: expected.tenantId,
    email_address: expected.email,
    reason: expected.reason,
  });
}
