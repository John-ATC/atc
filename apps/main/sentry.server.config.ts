// §25.5 — Sentry server config with PII-scrubbing beforeSend.

import * as Sentry from "@sentry/nextjs";
import { scrubPii, scrubSpan } from "@/lib/sentry/pii-scrubber";

const dsn = process.env.SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    tracesSampleRate: 0.1,
    beforeSend(event) {
      return scrubPii(event);
    },
    // tracesSampleRate > 0, so transaction/span events carry request URLs and
    // headers; beforeSend does not run for them.
    beforeSendTransaction(event) {
      return scrubPii(event);
    },
    // Every span of a transaction, and any span sent on its own (that path
    // skips beforeSendTransaction). A null return would send the span unscrubbed.
    beforeSendSpan(span) {
      return scrubSpan(span);
    },
    beforeBreadcrumb(breadcrumb) {
      return scrubPii(breadcrumb);
    },
  });
}
