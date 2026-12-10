// §25.5 — Sentry client config with PII-scrubbing beforeSend.
//
// Next 16 loads instrumentation-client.ts automatically in the browser (#640);
// the old sentry.client.config.ts was never imported by anything.
//
// Browser errors only (#640). The browser SDK writes DOM selectors, which carry
// aria-label/title/alt values (people's names in this app), into click and
// input breadcrumbs, INP spans and LCP/CLS data, and web-vital spans go out in
// envelopes that skip beforeSend and beforeSendTransaction. So the collectors
// are not installed: no browser tracing (pageload, navigation, web vitals), no
// DOM or console breadcrumbs. Fetch, XHR and navigation breadcrumbs stay; their
// URLs pass through the scrubber.
//
// Operator extensions to the redaction list go in lib/sentry/pii-scrubber.ts.

import * as Sentry from "@sentry/nextjs";
import { scrubPii, scrubSpan } from "@/lib/sentry/pii-scrubber";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    tracesSampleRate: 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    // @sentry/nextjs adds BrowserTracing to the defaults; an `integrations`
    // array would only be merged with them, so filter the defaults instead.
    integrations: (defaults) => [
      ...defaults.filter((i) => i.name !== "BrowserTracing" && i.name !== "Breadcrumbs"),
      Sentry.breadcrumbsIntegration({ dom: false, console: false }),
    ],
    beforeSend(event) {
      return scrubPii(event);
    },
    beforeSendTransaction(event) {
      return scrubPii(event);
    },
    // Backstop if tracing is ever turned back on: standalone spans pass only
    // through this hook, and a null return would send the span unscrubbed.
    beforeSendSpan(span) {
      return scrubSpan(span);
    },
    beforeBreadcrumb(breadcrumb) {
      return scrubPii(breadcrumb);
    },
  });
}

// Next calls this on App Router navigations. It is a no-op while browser
// tracing is not installed; withSentryConfig warns at build time without it.
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
