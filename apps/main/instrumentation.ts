import * as Sentry from "@sentry/nextjs";
import { verifyEnvAtBoot } from "@/lib/env";

export async function register() {
  verifyEnvAtBoot();

  // #640 — start Sentry for server and edge runtimes (no-op when SENTRY_DSN is
  // unset). The browser side is initialised by instrumentation-client.ts.
  if (process.env.NEXT_RUNTIME === "nodejs" || process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.server.config");
  }
}

// Reports errors thrown in nested Server Components, route handlers and actions.
export const onRequestError = Sentry.captureRequestError;
