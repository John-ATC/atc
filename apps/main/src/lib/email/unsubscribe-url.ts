// #719 — the one place an unsubscribe link is built.
//
// The handler is GET /api/email/unsubscribe?token=<signed token>
// (app/api/email/unsubscribe/route.ts). Every sender that puts an
// `unsubscribe_url` into an email goes through buildUnsubscribeUrl so the path,
// the query parameter and the signed token cannot drift apart again. A text-scan
// guard (test/unit/email/unsubscribe-url-guard.test.ts) flags the common ways of
// hand-building a link; it is a tripwire, not proof, so use this helper.

import "server-only";
import { signUnsubscribeToken } from "@/lib/email/unsubscribe-token";

const UNSUBSCRIBE_PATH = "/api/email/unsubscribe";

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
