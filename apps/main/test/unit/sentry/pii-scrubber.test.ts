// §25.5 — Sentry PII scrubber: drops every query value and fragment, redacts
// PII and credential keys at any depth, allow-lists headers, drops cookies,
// IPs and request bodies.

import { describe, it, expect, vi } from "vitest";
import { scrubPii, scrubSpan } from "@/lib/sentry/pii-scrubber";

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

  it("drops query values from URL fields, keeping the parameter names", () => {
    const out = scrubPii({ url: "/api/x?token=value-a&keep=value-b" }) as {
      url: string;
    };
    expect(out.url).toBe("/api/x?token=%5Bredacted%5D&keep=%5Bredacted%5D");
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

describe("URL strings", () => {
  it("redacts query values", () => {
    expect(scrubPii("/path?email=x@y.com&keep=ok")).toBe(
      "/path?email=%5Bredacted%5D&keep=%5Bredacted%5D",
    );
  });
  it("round-trips a URL without a query", () => {
    expect(scrubPii("/clean/path")).toBe("/clean/path");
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
    expect(json).toContain("/auth/callback#");
    expect(json).toContain("token_hash=");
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
    expect(scrubPii(`/x?${param}=s3cret&page=2`)).toBe(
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
// reauth page's redirect_to, OAuth next=) is percent-encoded once per hop. It
// is dropped with the value; a token path can still appear encoded in text.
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
    // The nested URL goes with the value; the outer parameter name stays.
    expect(json).toMatch(/(return|next)=%5Bredacted%5D/);
    expect(json).toContain("/home");
  });

  it.each([1, 2])("redacts a token path percent-encoded %i times outside a query", (times) => {
    let path = "/q/value-g";
    for (let i = 0; i < times; i++) path = encodeURIComponent(path);
    expect(scrubPii(`redirecting to ${path}`)).not.toContain("value-g");
  });
});

describe("scrubPii — query strings and fragments in every form", () => {
  it("drops object and pair values, not just PII keys", () => {
    const out = scrubPii({
      a: { query_string: { return: "/i/value-i", page: "2" } },
      b: { query_string: [["next", "/x?code=value-j"], ["page", "2"]] },
    });
    const json = JSON.stringify(out);
    expect(json).not.toContain("value-i");
    expect(json).not.toContain("value-j");
    expect(out).toEqual({
      a: { query_string: { return: "[redacted]", page: "2" } },
      b: { query_string: [["next", "[redacted]"], ["page", "2"]] },
    });
  });

  it("drops a bare fragment attribute whole", () => {
    const out = scrubPii({
      data: { "http.fragment": "access_token=value-k&type=magiclink", "url.fragment": "#otp=value-l" },
    }) as { data: Record<string, string> };
    expect(out.data["http.fragment"]).toBe("%5Bredacted%5D");
    expect(out.data["url.fragment"]).toBe("#%5Bredacted%5D");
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
      "https://app.example.test/q/[redacted]?x=%5Bredacted%5D",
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
    expect(warn.mock.calls[0]).toEqual(["[sentry] PII scrubber failed; event dropped or span blanked"]);
    warn.mockRestore();
  });
});

// #640 round 5 — query parameters were redacted only when their name was on a
// list, and the app's own URLs carry emails and names under other names: the
// database filters it sends (to_email=eq.<email>, or=(first_name.ilike.…)) and
// the search requests it receives (?contact_query=, ?search=). Every value is
// now dropped whatever the parameter is called; only the names stay, because
// they are code and tell you which filter or route failed.
describe("scrubPii — every query value is dropped, whatever the parameter is called", () => {
  const OUTBOUND = [
    "https://db.example.test/rest/v1/email_log?select=id&to_email=eq.user-b%40example.test&email_category=eq.marketing",
    "https://db.example.test/rest/v1/forum_invites?select=id&invitee_email=eq.user-b%40example.test",
    "https://db.example.test/rest/v1/email_accounts?select=id&email_address=eq.user-b%40example.test",
    "https://db.example.test/rest/v1/gmail_watch?select=id&connected_email=eq.user-b%40example.test",
    "https://db.example.test/rest/v1/contacts?select=id&or=%28first_name.ilike.*value-name*%2Cemail.ilike.*value-name*%29&limit=200",
  ];
  const INBOUND = [
    "https://app.example.test/api/bookings?contact_query=user-b%40example.test&page=2",
    "https://app.example.test/api/crm/contacts?search=value-name&limit=50",
  ];
  const leaked = (out: unknown) => JSON.stringify(out).match(/user-b|value-name/g);

  it.each(INBOUND)("error event: inbound %s and the outbound lookups it made", (url) => {
    const query = url.slice(url.indexOf("?") + 1);
    const out = scrubPii({
      exception: { values: [{ type: "Error", value: "lookup failed" }] },
      request: { url, method: "GET", query_string: query },
      breadcrumbs: OUTBOUND.map((u) => ({
        category: "http",
        data: { url: u.slice(0, u.indexOf("?")), "http.method": "GET", "http.query": u.slice(u.indexOf("?")) },
      })),
    });
    expect(leaked(out)).toBeNull();
    // Names and allow-listed pagination values stay for debugging.
    expect(JSON.stringify(out)).toMatch(/to_email=%5Bredacted%5D.*email_category=%5Bredacted%5D/);
    expect(JSON.stringify(out)).toContain("or=%5Bredacted%5D&limit=200");
  });

  it.each([...INBOUND, ...OUTBOUND])("transaction: %s in every attribute a URL rides", (url) => {
    const u = new URL(url);
    const data = {
      "url.full": url,
      "http.url": url,
      "http.target": u.pathname + u.search,
      "http.query": u.search.slice(1),
      "url.query": u.search.slice(1),
      "url.path": u.pathname,
    };
    const out = scrubPii({
      type: "transaction",
      transaction: `GET ${u.pathname}${u.search}`,
      request: { url, query_string: u.search.slice(1) },
      contexts: { trace: { data } },
      spans: [{ op: "http.client", description: `GET ${url}`, data: { ...data } }],
    });
    expect(leaked(out)).toBeNull();
    expect(JSON.stringify(out)).toContain(u.pathname);
  });

  it("keeps a value only for pagination and column-list parameters, and only if identifier-shaped", () => {
    expect(scrubPii("/rest/v1/contacts?select=id,first_name&order=created_at.desc&limit=10&offset=20&status=open")).toBe(
      "/rest/v1/contacts?select=id,first_name&order=created_at.desc&limit=10&offset=20&status=%5Bredacted%5D",
    );
    // An allow-listed name does not make any value safe.
    expect(scrubPii("/x?page=user-b%40example.test&limit=value%20a")).toBe(
      "/x?page=%5Bredacted%5D&limit=%5Bredacted%5D",
    );
    expect(scrubPii({ query_string: [["limit", "user-b@example.test"]] })).toEqual({
      query_string: [["limit", "[redacted]"]],
    });
  });

  it("treats a parameter name that is not code-shaped as data", () => {
    // ?<email> with no value, and percent-encoded names, are decoded first.
    expect(scrubPii("/x?user-b%40example.test&t%6Fken=value-a")).toBe("/x?%5Bredacted%5D&t%6Fken=%5Bredacted%5D");
    expect(scrubPii({ query_string: { "user-b@example.test": "1" } })).toEqual({
      query_string: { "[redacted]": "[redacted]" },
    });
  });

  it("drops query values in URLs inside free text (exception messages, log lines)", () => {
    const out = scrubPii({
      exception: { values: [{ type: "TypeError", value: "fetch failed: https://db.example.test/rest/v1/contacts?search=value-a&tenant_id=eq.value-b" }] },
      breadcrumbs: [{ category: "console", message: "GET /api/crm/contacts?search=value-c 500" }],
    });
    expect(JSON.stringify(out)).not.toMatch(/value-[abc]/);
    expect(JSON.stringify(out)).toContain("/rest/v1/contacts?search=%5Bredacted%5D");
  });

  it("does not mistake code for a query: optional chaining, ternaries, private fields, issue refs", () => {
    const text = "x?.y ? a : b; this.#z; refs #640; done?";
    expect(scrubPii(text)).toBe(text);
  });
});

describe("scrubPii — fragments and URL userinfo", () => {
  it("drops every fragment, including a hash route that carries an access token", () => {
    const out = scrubPii({
      request: { url: "https://app.example.test/#/q/value-a" },
      breadcrumbs: [{ category: "navigation", data: { from: "/home#section-value-b", to: "/auth/callback#access_token=value-c" } }],
    });
    expect(JSON.stringify(out)).not.toMatch(/value-[abc]/);
    expect(out).toEqual({
      request: { url: "https://app.example.test/#%5Bredacted%5D" },
      breadcrumbs: [{ category: "navigation", data: { from: "/home#%5Bredacted%5D", to: "/auth/callback#%5Bredacted%5D" } }],
    });
  });

  it("strips user:password@ from URLs, keeping the host", () => {
    const out = scrubPii({
      url: "https://user-a:value-a@db.internal:5432/x",
      message: "connect failed postgres://user-a:value-a@db.internal/app",
    });
    expect(out).toEqual({
      url: "https://db.internal:5432/x",
      message: "connect failed postgres://db.internal/app",
    });
  });
});

// Console breadcrumbs and setContext/setExtra carry arbitrary objects; their
// keys, not a fixed list of exact names, say what a value is.
describe("scrubPii — credential and personal-data keys at any depth", () => {
  it("redacts credential-like keys in plain objects and Maps (console arguments)", () => {
    const creds = {
      token: "value-a",
      password: "value-a",
      passwd: "value-a",
      secret: "value-a",
      authorization: "value-a",
      api_key: "value-a",
      apikey: "value-a",
      apiKey: "value-a",
      access_token: "value-a",
      refresh_token: "value-a",
      cookie: "value-a",
      session: "value-a",
      x_auth_token: "value-a",
      clientSecret: "value-a",
    };
    const out = scrubPii({
      category: "console",
      data: { arguments: ["ctx", { nested: { deeper: creds } }, new Map(Object.entries(creds))] },
    });
    expect(JSON.stringify(out)).not.toContain("value-a");
    expect(JSON.stringify(out)).toContain('"clientSecret":"[redacted]"');
  });

  it("matches personal-data key names by substring, not exact name", () => {
    const out = scrubPii({
      extra: {
        to_email: "value-a",
        invitee_email: "value-a",
        contactEmail: "value-a",
        first_name: "value-a",
        lastName: "value-a",
        phone_number: "value-a",
        mobile: 5550100,
        date_of_birth: "value-a",
        dob: "value-a",
        passport_number: "value-a",
        ssn: "value-a",
        home_address: "value-a",
        username: "value-a",
      },
    });
    expect(JSON.stringify(out)).not.toMatch(/value-a|5550100/);
  });

  it("does not blank structural Sentry fields that only resemble those words", () => {
    const event = {
      release: "atc@1.2.3",
      sdk: { name: "sentry.javascript.nextjs", version: "10.78.0" },
      exception: {
        values: [
          {
            type: "TypeError",
            value: "Cannot read properties of undefined",
            mechanism: { type: "generic", handled: true },
            stacktrace: {
              frames: [
                {
                  filename: "/app/.next/server/chunks/ssr/page.js",
                  function: "tokenize",
                  lineno: 12,
                  context_line: "const res = await fetch('/api/x?status=open');",
                },
              ],
            },
          },
        ],
      },
      transaction: "GET /api/contacts",
      contexts: {
        trace: {
          op: "http.server",
          data: {
            "server.address": "db.example.test",
            "net.host.name": "app.example.test",
            "gen_ai.usage.input_tokens": 120,
            "next.span_name": "GET /api/contacts",
          },
        },
        os: { name: "Linux" },
      },
      spans: [{ op: "db", description: "select contacts", data: { hostname: "h" } }],
      extra: { email_verified: true, phone: null },
    };
    expect(scrubPii(event)).toEqual(event);
  });
});

describe("scrubPii — free text", () => {
  it("redacts email addresses in every string, also percent-encoded", () => {
    const out = scrubPii({
      exception: { values: [{ type: "Error", value: "no account for user-b@example.test" }] },
      breadcrumbs: [
        { category: "console", message: "sent to user-c%40example.test", data: { arguments: ["to", "First.Last+tag@mail.example.test"] } },
      ],
      tags: { note: "owner user-d%2540example.test" },
    });
    expect(JSON.stringify(out)).not.toMatch(/user-[bcd]|First\.Last/);
    expect(JSON.stringify(out)).toContain("no account for [redacted]");
  });

  it("does not take package versions in paths for email addresses", () => {
    const path = "/app/node_modules/.pnpm/@sentry+core@10.78.0/node_modules/@sentry/core/index.js";
    expect(scrubPii(path)).toBe(path);
  });

  it("redacts credential and personal values written as name=value or JSON in a log line", () => {
    const out = scrubPii([
      "refresh failed refresh_token=value-a input_tokens=12",
      '{"password":"value-b","phone":5550100,"status":"ok"}',
    ]);
    expect(out).toEqual([
      "refresh failed refresh_token=[redacted] input_tokens=12",
      '{"password":"[redacted]","phone":"[redacted]","status":"ok"}',
    ]);
  });
});

describe("scrubPii — IP addresses as flat span attributes", () => {
  it("drops user.ip_address and every IP attribute the SDK and OpenTelemetry define", () => {
    const out = scrubPii({
      contexts: {
        trace: {
          data: {
            "user.ip_address": "192.0.2.10",
            "net.host.ip": "192.0.2.10",
            "host.ip": "192.0.2.10",
            "net.sock.peer.addr": "192.0.2.10",
            "net.sock.host.addr": "192.0.2.10",
            "network.local.address": "192.0.2.10",
            "source.address": "192.0.2.10",
            "destination.address": "192.0.2.10",
            "net.peer.port": 443,
          },
        },
      },
    });
    expect(out).toEqual({ contexts: { trace: { data: { "net.peer.port": 443 } } } });
  });
});

describe("scrubPii — AI span attributes", () => {
  // Off by SDK default (recordInputs/recordOutputs); prompts carry customer
  // names and trip details if anyone turns them on.
  it("keeps model, operation and token counts, drops prompt and response content", () => {
    const out = scrubPii({
      data: {
        "gen_ai.request.model": "model-a",
        "gen_ai.operation.name": "chat",
        "gen_ai.usage.input_tokens": 120,
        "gen_ai.input.messages": '[{"role":"user","content":"value-a"}]',
        "gen_ai.response.text": "value-a",
        "gen_ai.tool.input": "value-a",
        "gen_ai.system_instructions": "value-a",
      },
    });
    expect(out).toEqual({
      data: { "gen_ai.request.model": "model-a", "gen_ai.operation.name": "chat", "gen_ai.usage.input_tokens": 120 },
    });
  });
});

describe("scrubPii — user object", () => {
  // setUser would put names and emails under any key (name, geo, segment, …).
  it("keeps only the opaque id of a user object, whatever the other fields are called", () => {
    const out = scrubPii({ user: { id: "u1", name: "value-a", geo: { city: "value-a" }, segment: "value-a", ip_address: "192.0.2.10" } });
    expect(out).toEqual({ user: { id: "u1", name: "[redacted]", geo: "[redacted]", segment: "[redacted]" } });
  });

  it("does not drop native-frame instruction addresses as if they were IPs", () => {
    const frame = { instruction_addr: "0x1a2b", function: "f" };
    expect(scrubPii({ frames: [frame] })).toEqual({ frames: [frame] });
  });
});

// The scrubber runs synchronously in the SDK's hooks on every event; one
// pathological string must not stall the process (no quadratic backtracking).
describe("scrubPii — linear time on adversarial input", () => {
  it.each([
    ["word run", "a".repeat(200_000)],
    ["encoded @ run", "a%40".repeat(50_000)],
    ["dotted run then @", `${"a.".repeat(100_000)}@`],
    ["slashes", `//${"a:".repeat(100_000)}`],
    ["name= run", "token".repeat(40_000)],
    ["quotes", '"k":'.repeat(50_000)],
    ["query separators", `?${"&".repeat(200_000)}`],
    ["encoded token paths", " %2Fq".repeat(40_000)],
    ["unclosed selector attributes", '[title="'.repeat(25_000)],
    ["selector attributes", '[alt="a"]'.repeat(22_000)],
    ["colon pairs", "token:".repeat(33_000)],
    ["hash words", "a#".repeat(100_000)],
  ])("%s (200k characters)", (_label, s) => {
    const start = performance.now();
    scrubPii({ message: s });
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

// #640 round 5 — the browser SDK builds DOM selectors (htmlTreeAsString) for
// ui.click/ui.input breadcrumbs, INP span names and lcp.element / cls.source.*,
// including aria-label/title/alt values; the app puts people's names there
// (settings/users "Role for <member>", group-invite guest initials).
describe("scrubPii — DOM selector attribute values", () => {
  it("blanks aria-label and title values in a ui.click breadcrumb and an INP span name", () => {
    const out = scrubPii({
      breadcrumbs: [
        {
          category: "ui.click",
          message:
            'body > table > tr > td > button.h-8.w-[130px].text-xs[type="button"][aria-label="Role for Value-Name-K Value-Surname-K"][title="Can edit"]',
        },
        { category: "ui.click", message: 'button > div.flex.h-9.w-9[title="Value-Guest-L Value-Surname-L"]' },
      ],
      spans: [{ description: 'body > button[aria-label="Role for Value-Name-K Value-Surname-K"]', data: {} }],
      contexts: { trace: { data: { "lcp.element": 'body > img[alt="Value-Guest-J"]', "cls.source.1": 'div[title="Value-Guest-J"]' } } },
    });
    expect(JSON.stringify(out)).not.toMatch(/Value-(?:Name|Surname|Guest)/);
    expect((out as { breadcrumbs: Array<{ message: string }> }).breadcrumbs[0]!.message).toBe(
      'body > table > tr > td > button.h-8.w-[130px].text-xs[type="button"][aria-label="[redacted]"][title="[redacted]"]',
    );
  });

  it("blanks name, placeholder and data-* values, and an unterminated value to the end", () => {
    expect(
      scrubPii('input#q[name="Value-A"][placeholder="Value-B"] > div[data-person="Value-C"][alt="Value-D'),
    ).toBe('input#q[name="[redacted]"][placeholder="[redacted]"] > div[data-person="[redacted]"][alt="[redacted]');
  });

  it("keeps the element, classes, id and type of the selector", () => {
    const selector = 'form > button#save.btn.primary[type="submit"]';
    expect(scrubPii(selector)).toBe(selector);
  });
});

describe("scrubPii — `name: value` in free text", () => {
  it("redacts the value after a credential or personal-data name and a colon", () => {
    expect(scrubPii("login failed password: value-a for value-b")).toBe("login failed password: [redacted] for value-b");
    expect(scrubPii("Authorization: Bearer value-c, retrying")).toBe("Authorization: [redacted], retrying");
    expect(scrubPii("phone:value-d")).toBe("phone:[redacted]");
  });

  it("leaves other colon text alone", () => {
    const text = "TypeError: Cannot read properties of undefined (reading 'x') at foo (app.js:10:5)";
    expect(scrubPii(text)).toBe(text);
  });
});

describe("scrubPii — a # outside a URL is not a fragment", () => {
  it("keeps `Foo#bar`, `ul#nav` and code, and still drops URL fragments", () => {
    expect(scrubPii("TypeError: Foo#bar is not a function")).toBe("TypeError: Foo#bar is not a function");
    expect(scrubPii("ul#nav > li.active")).toBe("ul#nav > li.active");
    expect(scrubPii("open page.html#access_token=value-a and /home#value-b")).toBe(
      "open page.html#%5Bredacted%5D and /home#%5Bredacted%5D",
    );
  });
});

// beforeSendSpan: the SDK sends the ORIGINAL span when the hook returns null.
describe("scrubSpan", () => {
  it("scrubs a legacy span (description + data)", () => {
    const out = scrubSpan({
      span_id: "s1",
      trace_id: "t1",
      start_timestamp: 1,
      op: "http.client",
      description: "GET https://x.example.test/a?token=value-a",
      data: { "url.full": "https://x.example.test/a?token=value-a", "http.request.header.authorization": "value-a" },
    });
    expect(out).toEqual({
      span_id: "s1",
      trace_id: "t1",
      start_timestamp: 1,
      op: "http.client",
      description: "GET https://x.example.test/a?token=%5Bredacted%5D",
      data: { "url.full": "https://x.example.test/a?token=%5Bredacted%5D" },
    });
  });

  it("scrubs a streamed span (name + attributes)", () => {
    const out = scrubSpan({
      span_id: "s1",
      trace_id: "t1",
      start_timestamp: 1,
      end_timestamp: 2,
      status: "ok",
      is_segment: false,
      name: 'body > button[aria-label="Role for Value-Name-K"]',
      attributes: { "user.email": "value-b@example.test", "url.full": "https://x.example.test/?q=value-c" },
    });
    expect(JSON.stringify(out)).not.toMatch(/value-[bc]|Value-Name-K/);
    expect(out).toMatchObject({ span_id: "s1", end_timestamp: 2, status: "ok", is_segment: false });
  });

  it("returns a blanked span, never null or the original, when the walk throws", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const data = { "url.full": "https://x.example.test/?token=value-a" };
    Object.defineProperty(data, "boom", {
      enumerable: true,
      get() {
        throw new Error("unreadable");
      },
    });
    const out = scrubSpan({ span_id: "s1", trace_id: "t1", start_timestamp: 1, op: "http.client", description: "GET /q/value-a", data });
    expect(out).toEqual({
      span_id: "s1",
      trace_id: "t1",
      start_timestamp: 1,
      op: "http.client",
      description: "[span redacted: scrubber failed]",
      name: "[span redacted: scrubber failed]",
      data: {},
      attributes: {},
    });
  });
});
