// §25.5 — Sentry PII scrubber: redacts PII at any depth, strips PII
// query params, allow-lists headers, drops cookies, IPs and request bodies.

import { describe, it, expect, vi } from "vitest";
import { scrubPii, stripQueryParams } from "@/lib/sentry/pii-scrubber";

describe("scrubPii — recursive redaction", () => {
  it("redacts top-level PII keys", () => {
    const out = scrubPii({ email: "a@b.com", name: "Sarah" }) as Record<
      string,
      unknown
    >;
    expect(out.email).toBe("[redacted]");
    expect(out.name).toBe("Sarah");
  });

  it("redacts deeply nested PII", () => {
    const out = scrubPii({
      a: { b: { c: { phone: "555-0100", note: "ok" } } },
    }) as { a: { b: { c: { phone: string; note: string } } } };
    expect(out.a.b.c.phone).toBe("[redacted]");
    expect(out.a.b.c.note).toBe("ok");
  });

  it("redacts inside arrays", () => {
    const out = scrubPii({
      passengers: [
        { legal_first_name: "A", legal_last_name: "B" },
        { legal_first_name: "C", legal_last_name: "D" },
      ],
    }) as {
      passengers: Array<{ legal_first_name: string; legal_last_name: string }>;
    };
    expect(out.passengers[0]!.legal_first_name).toBe("[redacted]");
    expect(out.passengers[1]!.legal_last_name).toBe("[redacted]");
  });

  it("strips PII query params from URL fields", () => {
    const out = scrubPii({ url: "/api/x?token=secret123&keep=this" }) as {
      url: string;
    };
    expect(out.url).toContain("token=%5Bredacted%5D");
    expect(out.url).toContain("keep=this");
  });

  it("drops cookie headers", () => {
    const out = scrubPii({
      headers: { Cookie: "session=abc", "User-Agent": "test", "x-foo": "bar" },
    }) as { headers: Record<string, string> };
    expect(out.headers.Cookie).toBeUndefined();
    expect(out.headers["User-Agent"]).toBe("test");
  });
});

describe("scrubPii — request data attached by captureRequestError and tracing", () => {
  it("drops credential headers, not just cookie", () => {
    const out = scrubPii({
      request: {
        headers: {
          authorization: "Bearer abc",
          "X-Api-Key": "k",
          "set-cookie": "s=1",
          accept: "text/html",
        },
      },
    }) as { request: { headers: Record<string, string> } };
    expect(out.request.headers).toEqual({ accept: "text/html" });
  });

  it("drops request.cookies", () => {
    const out = scrubPii({
      request: { cookies: { session: "abc" }, method: "GET" },
    }) as {
      request: Record<string, unknown>;
    };
    expect(out.request).toEqual({ method: "GET" });
  });

  it("redacts PII params in request.query_string (string, pairs and object forms)", () => {
    const out = scrubPii({
      a: { query_string: "token=s3cret&page=2" },
      b: {
        query_string: [
          ["email", "x@y.com"],
          ["page", "2"],
        ],
      },
      c: { query_string: { code: "abc", page: "2" } },
    }) as Record<string, { query_string: unknown }>;
    expect(out.a!.query_string).toBe("token=%5Bredacted%5D&page=2");
    expect(out.b!.query_string).toEqual([
      ["email", "[redacted]"],
      ["page", "2"],
    ]);
    expect(out.c!.query_string).toEqual({ code: "[redacted]", page: "2" });
  });

  it("redacts PII params in span URL attributes and http.client descriptions", () => {
    const out = scrubPii({
      spans: [
        {
          description: "GET https://api.example.com/x?signature=abc&page=2",
          data: {
            "url.full": "https://api.example.com/x?key=abc",
            "http.query": "token=abc",
          },
        },
      ],
    }) as {
      spans: Array<{ description: string; data: Record<string, string> }>;
    };
    const span = out.spans[0]!;
    expect(span.description).not.toContain("abc");
    expect(span.description).toContain("page=2");
    expect(span.data["url.full"]).not.toContain("abc");
    expect(span.data["http.query"]).not.toContain("abc");
  });
});

describe("stripQueryParams", () => {
  it("redacts known PII params", () => {
    expect(stripQueryParams("/path?email=x@y.com&keep=ok")).toBe(
      "/path?email=%5Bredacted%5D&keep=ok",
    );
  });
  it("safely round-trips when no PII params are present", () => {
    expect(stripQueryParams("/clean?foo=bar")).toBe("/clean?foo=bar");
  });
});

// #640 — transaction events from the real SDK carry
// sdkProcessingMetadata.capturedSpanScope, a Scope that references itself. If the
// scrubber recursed into it, every transaction became a RangeError event instead.
describe("scrubPii — must never throw into the SDK", () => {
  function selfReferencingScope() {
    const scope: Record<string, unknown> = { _tags: {} };
    scope._self = scope;
    return scope;
  }

  it("handles a self-referencing capturedSpanScope and leaves it intact for the SDK", () => {
    const scope = selfReferencingScope();
    const event = {
      type: "transaction",
      transaction: "GET /q/[token]",
      request: { url: "https://app.example.com/q/tok_s3cret?token=s3cret" },
      sdkProcessingMetadata: {
        capturedSpanScope: scope,
        dynamicSamplingContext: { transaction: "/q/tok_s3cret", trace_id: "t1" },
      },
    };
    const out = scrubPii(event) as typeof event;
    expect(out).not.toBeNull();
    expect(out.sdkProcessingMetadata.capturedSpanScope).toBe(scope);
    expect(out.request.url).not.toContain("s3cret");
    expect(out.sdkProcessingMetadata.dynamicSamplingContext.transaction).not.toContain(
      "s3cret",
    );
    expect(out.sdkProcessingMetadata.dynamicSamplingContext.trace_id).toBe("t1");
  });

  it("replaces other reference cycles instead of recursing forever", () => {
    const extra: Record<string, unknown> = { note: "ok" };
    extra.self = extra;
    const shared = { a: 1 };
    const out = scrubPii({ extra, x: shared, y: shared }) as {
      extra: Record<string, unknown>;
      x: unknown;
      y: unknown;
    };
    expect(out.extra.self).toBe("[Circular]");
    expect(out.extra.note).toBe("ok");
    // A shared (non-cyclic) reference is not a cycle.
    expect(out.y).toEqual({ a: 1 });
  });

  it("drops the event (returns null) rather than throwing or sending it unscrubbed", () => {
    const event = { message: "x" };
    Object.defineProperty(event, "boom", {
      enumerable: true,
      get() {
        throw new Error("getter failed");
      },
    });
    expect(() => scrubPii(event)).not.toThrow();
    expect(scrubPii(event)).toBeNull();
  });
});

// Customer-facing routes carry a bearer token in the path (src/app/**/[token]).
describe("scrubPii — access tokens in URL paths, fragments and headers", () => {
  const TOKEN_PATHS = [
    "/q/tok_s3cret",
    "/i/tok_s3cret",
    "/companion/tok_s3cret",
    "/group/invite/tok_s3cret/chat",
    "/api/groups/invite/tok_s3cret/forum/threads/9",
    "/api/public/chat/tok_s3cret",
    "/api/public/quote/tok_s3cret/select",
  ];

  it.each(TOKEN_PATHS)("redacts the token in %s wherever the URL appears", (path) => {
    const out = scrubPii({
      transaction: `GET ${path}`,
      request: {
        url: `https://app.example.com${path}?page=2`,
        headers: { Referer: `https://app.example.com${path}`, accept: "text/html" },
      },
      breadcrumbs: [{ category: "navigation", data: { from: path, to: "/home" } }],
      spans: [
        {
          description: `GET ${path}`,
          data: { "http.target": path, "url.path": path, "http.url": `http://localhost:3000${path}` },
        },
      ],
      tags: { url: `https://app.example.com${path}` },
    });
    const json = JSON.stringify(out);
    expect(json).not.toContain("tok_s3cret");
    expect(json).toContain("page=2");
    expect(json).toContain("/home");
    expect(json).toContain("text/html");
  });

  it("keeps the route shape so events still group by route", () => {
    const out = scrubPii({ url: "/q/tok_s3cret" }) as { url: string };
    expect(out.url).toBe("/q/[redacted]");
  });

  it("does not redact look-alike paths that are not token routes", () => {
    const out = scrubPii({
      a: "/quotes/123",
      b: "/api/public/health",
      c: "/app/.next/server/app/q/page.js",
    });
    expect(out).toEqual({
      a: "/quotes/123",
      b: "/api/public/health",
      c: "/app/.next/server/app/q/page.js",
    });
  });

  it("redacts credential params in URL fragments and in any string", () => {
    const out = scrubPii({
      url: "https://app.example.com/auth/callback#access_token=s3cret&refresh_token=s3cret&type=magiclink",
      message: "fetch failed: https://x.example.com/v?token_hash=s3cret&sig=s3cret",
    });
    const json = JSON.stringify(out);
    expect(json).not.toContain("s3cret");
    expect(json).toContain("type=magiclink");
  });

  it.each([
    "token_hash",
    "access_token",
    "refresh_token",
    "id_token",
    "code_verifier",
    "api_key",
    "apikey",
    "sig",
    "secret",
    "password",
    "otp",
    "session",
  ])("redacts the %s query param", (param) => {
    expect(stripQueryParams(`/x?${param}=s3cret&page=2`)).toBe(
      `/x?${param}=%5Bredacted%5D&page=2`,
    );
  });

  it("drops every credential header this app receives", () => {
    const out = scrubPii({
      request: {
        headers: {
          authorization: "s3cret",
          "Proxy-Authorization": "s3cret",
          "x-api-key": "s3cret",
          "x-goog-api-key": "s3cret",
          "set-cookie": "s3cret",
          "stripe-signature": "s3cret",
          "svix-signature": "s3cret",
          "x-hub-signature-256": "s3cret",
          "x-webhook-signature": "s3cret",
          "x-inngest-signature": "s3cret",
          "x-atc-isolation-challenge": "s3cret",
          "x-csrf-token": "s3cret",
          "x-supabase-auth": "s3cret",
          "user-agent": "test",
          "x-user-email": "someone@example.test",
          "svix-id": "msg_1",
        },
      },
    }) as { request: { headers: Record<string, string> } };
    // Allow-list: a header the scrubber does not know is dropped too.
    expect(out.request.headers).toEqual({ "user-agent": "test" });
  });
});

// #640 — the SDK also copies request headers onto the http.server span of every
// transaction, one attribute per header and one per cookie, e.g.
// http.request.header.cookie.<cookie name>. They never pass through a `headers`
// object, so they need their own allow-list check.
describe("scrubPii — request data on transaction span attributes", () => {
  function transaction(data: Record<string, unknown>) {
    return {
      type: "transaction",
      contexts: { trace: { data } },
      spans: [{ description: "GET /x", data: { ...data } }],
    };
  }

  it("drops cookie, credential and unknown header attributes, keeps allow-listed ones", () => {
    const out = scrubPii(
      transaction({
        "http.request.header.cookie._ms_pending_email": "someone%40example.test",
        "http.request.header.cookie.atc_attribution_pending": "cookie-value-a",
        "http.request.header.authorization": "Bearer value-b",
        "http.request.header.x_api_key": "value-c",
        "http.request.header.x_user_email": "someone@example.test",
        "http.request.header.baggage": "sentry-transaction=GET%20%2Fq%2Fvalue-d",
        "http.response.header.set_cookie.sid": "value-e",
        "http.request.header.user_agent": "test-agent",
        "http.request.header.accept_language": "en",
        "http.request.header.referer": "https://app.example.test/q/value-f",
        "http.method": "GET",
      }),
    ) as ReturnType<typeof transaction>;
    const expected = {
      "http.request.header.user_agent": "test-agent",
      "http.request.header.accept_language": "en",
      "http.request.header.referer": "https://app.example.test/q/[redacted]",
      "http.method": "GET",
    };
    expect(out.contexts.trace.data).toEqual(expected);
    expect(out.spans[0]!.data).toEqual(expected);
  });

  it("drops client IP addresses", () => {
    const out = scrubPii({
      ...transaction({
        "http.client_ip": "192.0.2.10",
        "client.address": "192.0.2.10",
        "net.peer.ip": "192.0.2.10",
        "network.peer.address": "192.0.2.10",
        "http.method": "GET",
      }),
      user: { ip_address: "192.0.2.10", id: "u1" },
    });
    expect(JSON.stringify(out)).not.toContain("192.0.2.10");
    expect(JSON.stringify(out)).toContain('"http.method":"GET"');
    expect(JSON.stringify(out)).toContain('"id":"u1"');
  });

  it("drops request bodies: request.data with or without method, and body attributes", () => {
    const out = scrubPii({
      request: { url: "/api/x", data: '{"note":"body-value"}' },
      contexts: { trace: { data: { "http.request.body.data": '{"note":"body-value"}', "http.method": "POST" } } },
    });
    expect(JSON.stringify(out)).not.toContain("body-value");
    expect(out).toEqual({
      request: { url: "/api/x" },
      contexts: { trace: { data: { "http.method": "POST" } } },
    });
  });
});

// A URL carried inside another URL's parameter (the proxy's ?return=, the
// reauth page's redirect_to, OAuth next=) is percent-encoded once per hop.
describe("scrubPii — encoded URLs nested in redirect parameters", () => {
  const inner = "/q/value-g?token=value-h&page=2";
  const once = encodeURIComponent(inner);
  const twice = encodeURIComponent(`/auth/reauth?return=${once}`);

  it.each([
    ["once", `return=${once}`],
    ["twice", `next=${twice}`],
  ])("redacts tokens encoded %s in every place a URL rides", (_label, query) => {
    const out = scrubPii({
      transaction: `GET /auth/reauth?${query}`,
      request: { url: `https://app.example.test/auth/reauth?${query}`, query_string: query },
      contexts: {
        trace: {
          data: {
            "url.full": `https://app.example.test/auth/reauth?${query}`,
            "http.target": `/auth/reauth?${query}`,
            "url.query": query,
          },
        },
      },
      breadcrumbs: [{ category: "navigation", data: { from: `/auth/reauth?${query}`, to: "/home" } }],
    });
    const json = JSON.stringify(out);
    expect(json).not.toContain("value-g");
    expect(json).not.toContain("value-h");
    expect(json).toContain("page");
    expect(json).toContain("/home");
  });

  it("does not touch an encoded look-alike path", () => {
    const query = `return=${encodeURIComponent("/quotes/123")}`;
    expect(scrubPii({ url: `/auth/reauth?${query}` })).toEqual({ url: `/auth/reauth?${query}` });
  });
});

describe("scrubPii — query strings and fragments in every form", () => {
  it("scrubs object and pair values, not just PII keys", () => {
    const out = scrubPii({
      a: { query_string: { return: "/i/value-i", page: "2" } },
      b: { query_string: [["next", "/x?code=value-j"], ["page", "2"]] },
    });
    const json = JSON.stringify(out);
    expect(json).not.toContain("value-i");
    expect(json).not.toContain("value-j");
    expect(out).toEqual({
      a: { query_string: { return: "/i/[redacted]", page: "2" } },
      b: { query_string: [["next", "/x?code=%5Bredacted%5D"], ["page", "2"]] },
    });
  });

  it("redacts credentials in a bare fragment attribute", () => {
    const out = scrubPii({
      data: { "http.fragment": "access_token=value-k&type=magiclink", "url.fragment": "#otp=value-l" },
    }) as { data: Record<string, string> };
    expect(out.data["http.fragment"]).toBe("access_token=%5Bredacted%5D&type=magiclink");
    expect(out.data["url.fragment"]).toBe("#otp=%5Bredacted%5D");
  });
});

// beforeBreadcrumb receives console arguments before the SDK normalises them.
describe("scrubPii — console breadcrumb arguments keep their values", () => {
  it("converts Error, Date, Map, Set and URL arguments like the SDK, scrubbed", () => {
    const err = new Error("failed at /q/value-m");
    const out = scrubPii({
      category: "console",
      data: {
        arguments: [
          err,
          new Date(0),
          new Map<string, unknown>([["path", "/q/value-n"], ["email", "someone@example.test"], ["n", 1]]),
          new Set(["/i/value-o"]),
          new URL("https://app.example.test/q/value-p?x=1"),
          new Date(Number.NaN),
        ],
      },
    }) as { data: { arguments: unknown[] } };
    expect(out.data.arguments).toEqual([
      { name: "Error", message: "failed at /q/[redacted]", stack: expect.stringContaining("Error: failed at /q/[redacted]") },
      "1970-01-01T00:00:00.000Z",
      { path: "/q/[redacted]", email: "[redacted]", n: 1 },
      ["/i/[redacted]"],
      "https://app.example.test/q/[redacted]?x=1",
      null,
    ]);
    expect(JSON.stringify(out)).not.toMatch(/value-[mnop]/);
  });
});

describe("scrubPii — a scrub failure is reported", () => {
  it("warns once (without the event) when it drops an event", async () => {
    vi.resetModules();
    const { scrubPii: fresh } = await import("@/lib/sentry/pii-scrubber");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const event = {};
    Object.defineProperty(event, "boom", {
      enumerable: true,
      get() {
        throw new Error("getter failed");
      },
    });
    expect(fresh(event)).toBeNull();
    expect(fresh(event)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual(["[sentry] PII scrubber failed; event dropped"]);
    warn.mockRestore();
  });
});
