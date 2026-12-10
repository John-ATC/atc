// §25.5 — Sentry client config with PII-scrubbing beforeSend.
//
// Next 16 loads instrumentation-client.ts automatically in the browser (#640);
// the old sentry.client.config.ts was never imported by anything.
//
// Operator extensions to the redaction list go in lib/sentry/pii-scrubber.ts.

import * as Sentry from "@sentry/nextjs";
import { scrubPii } from "@/lib/sentry/pii-scrubber";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    tracesSampleRate: 0.1,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    beforeSend(event) {
      return scrubPii(event);
    },
    // tracesSampleRate > 0, so transaction/span events carry request URLs and
    // headers; beforeSend does not run for them.
    beforeSendTransaction(event) {
      return scrubPii(event);
    },
    beforeBreadcrumb(breadcrumb) {
      return scrubPii(breadcrumb);
    },
  });
}

// Lets Sentry trace App Router navigations.
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
