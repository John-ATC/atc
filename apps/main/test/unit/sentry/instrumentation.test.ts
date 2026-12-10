// #640 — Sentry start-up contract for instrumentation.ts / instrumentation-client.ts.
// Why: Sentry is the only error signal in production, so it must start whenever a DSN
// is set, must not depend on env validation passing (verifyEnvAtBoot has never fully
// passed in production), and its transaction events must be PII-scrubbed because
// tracesSampleRate > 0 sends request URLs and headers outside beforeSend.
// In the browser the SDK also writes DOM selectors (aria-label/title values, which
// hold people's names here) into click breadcrumbs and web-vital spans, and sends
// web-vital spans past every hook but beforeSendSpan, so the browser config does
// not install those collectors at all.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentryInit = vi.fn();
vi.mock("@sentry/nextjs", () => ({
  init: sentryInit,
  captureRequestError: vi.fn(),
  captureRouterTransitionStart: vi.fn(),
  breadcrumbsIntegration: (options: unknown) => ({ name: "Breadcrumbs", options }),
}));

const verifyEnvAtBoot = vi.fn();
vi.mock("@/lib/env", () => ({ verifyEnvAtBoot }));

type Integration = { name: string; options?: Record<string, unknown> };
type InitOptions = {
  dsn: string;
  tracesSampleRate: number;
  integrations: (defaults: Integration[]) => Integration[];
  beforeSendSpan: (s: unknown) => unknown;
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

// The defaults @sentry/nextjs passes on the client (browser defaults + BrowserTracing).
const CLIENT_DEFAULTS: Integration[] = [
  "InboundFilters",
  "FunctionToString",
  "BrowserApiErrors",
  "Breadcrumbs",
  "GlobalHandlers",
  "LinkedErrors",
  "Dedupe",
  "HttpContext",
  "BrowserSession",
  "BrowserTracing",
  "NextjsClientStackFrameNormalization",
].map((name) => ({ name }));

// A span as the SDK hands it to beforeSendSpan: an INP span named by the
// clicked element's selector, and a fetch span with a token in its URL.
const SPANS = [
  {
    span_id: "span-a",
    trace_id: "trace-a",
    start_timestamp: 1,
    timestamp: 2,
    op: "ui.interaction.click",
    description: 'body > button.h-8[aria-label="Role for Value-Name-K Value-Surname-K"]',
    data: { transaction: "/settings/users", "sentry.op": "ui.interaction.click" },
  },
  {
    span_id: "span-b",
    trace_id: "trace-a",
    start_timestamp: 1,
    op: "http.client",
    description: "GET https://sb.example.com/rest?signature=s3cret",
    data: { "url.full": "https://sb.example.com/rest?signature=s3cret", "http.request.header.cookie": "s3cret" },
  },
];

// A span whose attributes cannot be read: the walk throws on it.
function throwingSpan() {
  const data = { "url.full": "https://x.example.com/?token=s3cret" };
  Object.defineProperty(data, "boom", {
    enumerable: true,
    get() {
      throw new Error("unreadable");
    },
  });
  return { span_id: "span-c", trace_id: "trace-c", start_timestamp: 1, description: "GET /q/s3cret", data };
}

async function clientOptions(): Promise<InitOptions> {
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://abc@o1.ingest.sentry.io/1");
  await import("../../../instrumentation-client");
  return sentryInit.mock.calls[0]![0] as InitOptions;
}

async function serverOptions(): Promise<InitOptions> {
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("SENTRY_DSN", "https://abc@o1.ingest.sentry.io/1");
  const { register } = await import("../../../instrumentation");
  await register();
  return sentryInit.mock.calls[0]![0] as InitOptions;
}

function expectSpanScrubbed(beforeSendSpan: InitOptions["beforeSendSpan"]) {
  for (const span of SPANS) {
    const out = beforeSendSpan(span) as { span_id: string; op: string };
    expect(out).not.toBeNull();
    expect(out.span_id).toBe(span.span_id);
    expect(out.op).toBe(span.op);
    expect(JSON.stringify(out)).not.toMatch(/s3cret|Value-Name-K|Value-Surname-K/);
  }
  // Never null and never the original: the SDK would send the original span.
  const out = beforeSendSpan(throwingSpan()) as { span_id: string; trace_id: string };
  expect(out).not.toBeNull();
  expect(out).toMatchObject({ span_id: "span-c", trace_id: "trace-c", data: {} });
  expect(JSON.stringify(out)).not.toContain("s3cret");
}

describe("browser config collects no DOM-derived data", () => {
  it("does not install browser tracing (no pageload/navigation transactions or web-vital spans)", async () => {
    const opts = await clientOptions();
    const names = opts.integrations(CLIENT_DEFAULTS).map((i) => i.name);
    expect(names).not.toContain("BrowserTracing");
    // The error-capturing defaults stay.
    expect(names).toEqual(expect.arrayContaining(["GlobalHandlers", "BrowserApiErrors", "LinkedErrors", "HttpContext"]));
  });

  it("sets the browser traces sample rate to 0", async () => {
    const opts = await clientOptions();
    expect(opts.tracesSampleRate).toBe(0);
  });

  it("turns DOM and console breadcrumbs off and keeps fetch, xhr and navigation breadcrumbs", async () => {
    const opts = await clientOptions();
    const breadcrumbs = opts.integrations(CLIENT_DEFAULTS).filter((i) => i.name === "Breadcrumbs");
    expect(breadcrumbs).toHaveLength(1);
    const options = { dom: true, console: true, fetch: true, xhr: true, history: true, ...breadcrumbs[0]!.options };
    expect(options).toMatchObject({ dom: false, console: false, fetch: true, xhr: true, history: true });
  });

  it("client beforeSendSpan scrubs spans and never returns null, even when the walk throws", async () => {
    const opts = await clientOptions();
    expectSpanScrubbed(opts.beforeSendSpan);
  });
});

describe("server and edge spans are PII-scrubbed", () => {
  it("server beforeSendSpan scrubs spans and never returns null, even when the walk throws", async () => {
    const opts = await serverOptions();
    expectSpanScrubbed(opts.beforeSendSpan);
  });

  it("server config keeps tracing at 0.1", async () => {
    const opts = await serverOptions();
    expect(opts.tracesSampleRate).toBe(0.1);
  });
});
