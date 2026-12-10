import * as Sentry from "@sentry/nextjs";
import { verifyEnvAtBoot } from "@/lib/env";

export async function register() {
  // #640 — start Sentry for server and edge runtimes (no-op when SENTRY_DSN is
  // unset) BEFORE env validation: a missing-env failure must not stop error
  // reporting from starting. The browser side is initialised by
  // instrumentation-client.ts.
  try {
    if (
      process.env.NEXT_RUNTIME === "nodejs" ||
      process.env.NEXT_RUNTIME === "edge"
    ) {
      await import("./sentry.server.config");
    }
  } finally {
    verifyEnvAtBoot();
  }
}

// Reports errors thrown in nested Server Components, route handlers and actions.
export const onRequestError = Sentry.captureRequestError;
