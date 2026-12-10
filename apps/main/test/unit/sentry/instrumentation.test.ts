// #640 — Sentry start-up contract for instrumentation.ts / instrumentation-client.ts.
// Why: Sentry is the only error signal in production, so it must start whenever a DSN
// is set, must not depend on env validation passing (verifyEnvAtBoot has never fully
// passed in production), and its transaction events must be PII-scrubbed because
// tracesSampleRate > 0 sends request URLs and headers outside beforeSend.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentryInit = vi.fn();
vi.mock("@sentry/nextjs", () => ({
  init: sentryInit,
  captureRequestError: vi.fn(),
  captureRouterTransitionStart: vi.fn(),
}));

const verifyEnvAtBoot = vi.fn();
vi.mock("@/lib/env", () => ({ verifyEnvAtBoot }));

type InitOptions = {
  dsn: string;
  beforeSend: (e: unknown) => unknown;
  beforeSendTransaction: (e: unknown) => unknown;
  beforeBreadcrumb: (b: unknown) => unknown;
};

const TRANSACTION = {
  type: "transaction",
  request: {
    url: "https://app.example.com/api/x?token=s3cret&page=2",
    query_string: "token=s3cret&page=2",
    headers: {
      authorization: "Bearer s3cret",
      cookie: "sb=s3cret",
      accept: "text/html",
    },
  },
  spans: [{ description: "GET https://sb.example.com/rest?signature=s3cret" }],
};

function expectScrubbed(event: unknown) {
  const json = JSON.stringify(event);
  expect(json).not.toContain("s3cret");
  expect(json).toContain("page=2");
  expect(json).toContain("text/html");
}

beforeEach(() => {
  vi.resetModules();
  sentryInit.mockReset();
  verifyEnvAtBoot.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("register() — server and edge Sentry start-up", () => {
  it("does not initialise Sentry without a DSN", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("SENTRY_DSN", "");
    const { register } = await import("../../../instrumentation");
    await register();
    expect(sentryInit).not.toHaveBeenCalled();
  });

  it.each(["nodejs", "edge"])(
    "initialises Sentry with the DSN in the %s runtime",
    async (runtime) => {
      vi.stubEnv("NEXT_RUNTIME", runtime);
      vi.stubEnv("SENTRY_DSN", "https://abc@o1.ingest.sentry.io/1");
      const { register } = await import("../../../instrumentation");
      await register();
      expect(sentryInit).toHaveBeenCalledOnce();
      expect((sentryInit.mock.calls[0]![0] as InitOptions).dsn).toBe(
        "https://abc@o1.ingest.sentry.io/1",
      );
    },
  );

  it("starts Sentry even when verifyEnvAtBoot throws, and still surfaces the env error", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("SENTRY_DSN", "https://abc@o1.ingest.sentry.io/1");
    verifyEnvAtBoot.mockImplementation(() => {
      throw new Error("Missing or invalid environment variables");
    });
    const { register } = await import("../../../instrumentation");
    await expect(register()).rejects.toThrow(
      "Missing or invalid environment variables",
    );
    expect(sentryInit).toHaveBeenCalledOnce();
  });

  it("still runs env validation when Sentry start-up fails", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("SENTRY_DSN", "https://abc@o1.ingest.sentry.io/1");
    sentryInit.mockImplementation(() => {
      throw new Error("sentry init failed");
    });
    const { register } = await import("../../../instrumentation");
    await expect(register()).rejects.toThrow("sentry init failed");
    expect(verifyEnvAtBoot).toHaveBeenCalledOnce();
  });
});

describe("transaction events are PII-scrubbed", () => {
  it("server config scrubs transactions, errors and breadcrumbs", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("SENTRY_DSN", "https://abc@o1.ingest.sentry.io/1");
    const { register } = await import("../../../instrumentation");
    await register();
    const opts = sentryInit.mock.calls[0]![0] as InitOptions;
    expectScrubbed(opts.beforeSendTransaction(TRANSACTION));
    expectScrubbed(opts.beforeSend(TRANSACTION));
    expect(
      JSON.stringify(
        opts.beforeBreadcrumb({
          category: "fetch",
          data: { url: TRANSACTION.request.url },
        }),
      ),
    ).not.toContain("s3cret");
  });

  it("client config scrubs transactions", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://abc@o1.ingest.sentry.io/1");
    await import("../../../instrumentation-client");
    const opts = sentryInit.mock.calls[0]![0] as InitOptions;
    expectScrubbed(opts.beforeSendTransaction(TRANSACTION));
  });

  it("client config does not initialise without a DSN", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    await import("../../../instrumentation-client");
    expect(sentryInit).not.toHaveBeenCalled();
  });
});
