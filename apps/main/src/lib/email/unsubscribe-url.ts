// #719 — the one place an unsubscribe link is built.
//
// The handler is GET /api/email/unsubscribe?token=<signed token>
// (app/api/email/unsubscribe/route.ts). Every sender that puts an
// `unsubscribe_url` into an email goes through buildUnsubscribeUrl so the path,
// the query parameter and the signed token cannot drift apart again. A guard
// test (test/unit/email/unsubscribe-url-guard.test.ts) fails when a source file
// builds an unsubscribe URL any other way.

import "server-only";
import { signUnsubscribeToken } from "@/lib/email/unsubscribe-token";

export const UNSUBSCRIBE_PATH = "/api/email/unsubscribe";

export async function buildUnsubscribeUrl(args: {
  baseUrl: string;
  email: string;
  tenantId: string;
  category: string;
}): Promise<string> {
  if (!/^https?:\/\/[^/]/.test(args.baseUrl)) {
    throw new Error("buildUnsubscribeUrl: baseUrl must be an absolute http(s) URL");
  }
  const token = await signUnsubscribeToken({
    email: args.email,
    tenant_id: args.tenantId,
    category: args.category,
  });
  return `${args.baseUrl.replace(/\/$/, "")}${UNSUBSCRIBE_PATH}?token=${encodeURIComponent(token)}`;
}
