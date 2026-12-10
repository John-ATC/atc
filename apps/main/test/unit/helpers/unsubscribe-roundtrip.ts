// #719 — shared assertion: an unsubscribe link taken from a rendered email must
// reach the real handler and record the suppression it was signed for.
//
// The handler lives at app/api/email/unsubscribe/route.ts, so the link's path
// has to be exactly /api/email/unsubscribe (Next maps the file to that path;
// there is no page, rewrite or alias for any other path). The handler is then
// called with the link's own query string and must redirect to
// /email/unsubscribe-confirmed after upserting an email_suppressions row.

import { expect, vi } from "vitest";

export const TEST_HMAC_KEY = "test-hmac-key-32-bytes-long-pad!!";

export async function expectLinkUnsubscribes(
  link: unknown,
  expected: { email: string; tenantId: string },
): Promise<void> {
  expect(typeof link).toBe("string");
  const url = new URL(link as string);
  expect(url.pathname).toBe("/api/email/unsubscribe");
  expect([...url.searchParams.keys()]).toEqual(["token"]);

  const upsert = vi.fn().mockResolvedValue({ data: null, error: null });
  vi.resetModules();
  vi.doMock("@/lib/db/service-role-client", () => ({
    createServiceRoleClient: () => ({ from: () => ({ upsert }) }),
  }));
  vi.doUnmock("@/lib/email/unsubscribe-token");
  try {
    const { GET } = await import("@/app/api/email/unsubscribe/route");
    const response = await GET(new Request(url));
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe("/email/unsubscribe-confirmed");
  } finally {
    vi.doUnmock("@/lib/db/service-role-client");
  }
  expect(upsert).toHaveBeenCalledTimes(1);
  expect(upsert.mock.calls[0]![0]).toMatchObject({
    tenant_id: expected.tenantId,
    email_address: expected.email,
  });
}
