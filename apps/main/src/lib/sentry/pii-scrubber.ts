// §25.5 / §26.13 — Sentry PII scrubbing.
//
// Used by instrumentation-client.ts and sentry.server.config.ts in the
// beforeSend, beforeSendTransaction and beforeBreadcrumb hooks, the last hooks
// before an error event, a transaction (with its spans) or a breadcrumb is sent.
// No imports and no Node-only APIs: the server config also loads in the edge
// runtime. One recursive walk over the whole event:
//   • Redacts any field whose key is in PII_FIELD_NAMES (case-insensitive).
//   • In every string: redacts the values of PII_QUERY_PARAMS and the access
//     token in TOKEN_PATH_PREFIXES routes, also when the URL is percent-encoded
//     inside another URL's parameter (?return=, ?next=), up to two levels deep.
//   • Headers are allow-listed (SAFE_HEADERS), both as `headers` objects and as
//     the per-header span attributes the SDK adds to transactions
//     (http.request.header.<name>, including one attribute per cookie).
//   • Drops client IP addresses, request.cookies, the request body (request.data) and body span
//     attributes. A handler that wants a body in an event must redact it and
//     attach it itself (Sentry.setExtra).
//
// Exported standalone so it can be unit-tested without the Sentry SDK.

const PII_FIELD_NAMES = new Set([
  "email",
  "phone",
  "dob",
  "date_of_birth",
  "passport_number",
  "passport_number_encrypted",
  "legal_first_name",
  "legal_last_name",
  "ssn",
  "tax_id",
  "credit_card",
]);

const PII_QUERY_PARAMS = new Set([
  "email",
  "token",
  "token_hash",
  "access_token",
  "refresh_token",
  "id_token",
  "code",
  "code_verifier",
  "key",
  "api_key",
  "apikey",
  "signature",
  "sig",
  "secret",
  "password",
  "otp",
  "session",
]);

// Routes whose next path segment is a bearer token (src/app/**/[token]).
const TOKEN_PATH_PREFIXES = [
  "q",
  "i",
  "companion",
  "group/invite",
  "api/groups/invite",
  "api/public/chat",
  "api/public/quote",
];

// Lowercase header names kept in events. Every other header (cookies,
// credentials, signatures, IP and custom headers) is dropped.
const SAFE_HEADERS = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "content-length",
  "content-type",
  "host",
  "origin",
  "referer",
  "user-agent",
  "purpose",
  "sec-purpose",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "sec-fetch-user",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
  "rsc",
  "next-router-prefetch",
  "x-request-id",
  "x-vercel-id",
  "x-vercel-cache",
]);

// Span attributes: http.request.header.<name>[.<cookie>] (name has - as _),
// and the request/response body.
const HEADER_ATTRIBUTE = /^http\.(?:request|response)\.header\.([^.]+)/;
const BODY_ATTRIBUTE = /^http\.(?:request|response)\.body(?:\.|$)/;
// Client IP addresses (span attributes from X-Forwarded-For or the socket, user.ip_address).
const IP_KEYS = new Set([
  "ip_address",
  "http.client_ip",
  "client.address",
  "net.peer.ip",
  "net.sock.peer.addr",
  "network.peer.address",
]);

// Span attribute keys that hold a full URL / a bare query string or fragment.
const URL_KEYS = new Set(["url", "url.full", "http.url"]);
const QUERY_KEYS = new Set([
  "query_string",
  "http.query",
  "url.query",
  "http.fragment",
  "url.fragment",
]);

const REDACTED = "[redacted]";
const REDACTED_ENCODED = encodeURIComponent(REDACTED);

// A character as it appears after `depth` rounds of encodeURIComponent.
function enc(ch: string, depth: number): string {
  if (depth === 0) return ch.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const hex = ch.charCodeAt(0).toString(16).toUpperCase();
  return (depth === 1 ? "%" : "%25") + hex;
}

// Not `ch` at this depth: the value stops at the next delimiter of its URL.
function until(depth: number, chars: string[]): string {
  if (depth === 0) return "";
  return `(?!${chars.map((c) => enc(c, depth)).join("|")})`;
}

const SCRUB_PATTERNS: Array<[RegExp, string]> = [0, 1, 2].flatMap((d) => {
  const names = [...PII_QUERY_PARAMS].join("|");
  const sep = ["?", "&", "#", ";"].map((c) => enc(c, d)).join("|");
  const param = new RegExp(
    `((?:${sep})(?:${names})${enc("=", d)})(?:${until(d, ["&", "#"])}[^&#\\s"'<>])*`,
    "gi",
  );
  // The token route must start the path: at the start of the string, after
  // whitespace, a quote or `=`, or after //host (no scheme pattern: it
  // backtracks quadratically on long strings).
  const slash = enc("/", d);
  const prefixes = TOKEN_PATH_PREFIXES.map((p) => p.split("/").join(slash)).join("|");
  const path = new RegExp(
    `(^|[\\s"'(=]|%3D|%253D|${slash}${slash}(?:${until(d, ["/"])}[^/\\s?#"'&])+)` +
      `(${slash}(?:${prefixes})${slash})(?:${until(d, ["/", "?", "#", "&"])}[^/?#&\\s"'<>])+`,
    "gi",
  );
  return [
    [param, `$1${REDACTED_ENCODED}`],
    [path, `$1$2${REDACTED}`],
  ];
});

let warnedOnFailure = false;

// Returns null (drop the event) if scrubbing throws: an unscrubbed event must
// never be sent, and a throw here would make Sentry send the error instead.
export function scrubPii<T>(value: T): T | null {
  try {
    return walk(value, new WeakSet(), undefined) as T;
  } catch {
    // Once per process: the warning's own console breadcrumb comes back here.
    if (!warnedOnFailure) {
      warnedOnFailure = true;
      console.warn("[sentry] PII scrubber failed; event dropped");
    }
    return null;
  }
}

function scrubString(s: string): string {
  return SCRUB_PATTERNS.reduce((acc, [re, to]) => acc.replace(re, to), s);
}

function isSafeHeader(name: string): boolean {
  return SAFE_HEADERS.has(name.toLowerCase().replace(/_/g, "-"));
}

function walk(value: unknown, ancestors: WeakSet<object>, parentKey: string | undefined): unknown {
  if (typeof value === "string") return scrubString(value);
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) return "[Circular]";
  ancestors.add(value);
  const out = walkObject(value, ancestors, parentKey);
  ancestors.delete(value);
  return out;
}

function walkObject(value: object, ancestors: WeakSet<object>, parentKey: string | undefined): unknown {
  if (Array.isArray(value)) return value.map((v) => walk(v, ancestors, parentKey));
  // beforeBreadcrumb sees raw console arguments, before the SDK normalises them;
  // convert the non-plain ones the way the SDK would instead of losing them.
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    if (value instanceof Error) {
      const { name, message, stack } = value;
      return walkEntries({ ...value, name, message, stack }, ancestors);
    }
    if (value instanceof Map) {
      return walkEntries(Object.fromEntries([...value].map(([k, v]) => [String(k), v])), ancestors);
    }
    if (value instanceof Set) return walk([...value], ancestors, parentKey);
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === "function") return walk(toJSON.call(value), ancestors, parentKey);
  }
  return walkEntries(value as Record<string, unknown>, ancestors, parentKey);
}

function walkEntries(
  value: Record<string, unknown>,
  ancestors: WeakSet<object>,
  parentKey?: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (PII_FIELD_NAMES.has(key.toLowerCase())) {
      out[key] = REDACTED;
      continue;
    }
    if (key === "sdkProcessingMetadata" && v && typeof v === "object") {
      // SDK-internal and deleted before the envelope is built, except the
      // dynamicSamplingContext (the envelope's trace header). It holds live
      // Scope objects (self-referencing) that the SDK still reads after us.
      const meta = v as Record<string, unknown>;
      out[key] = meta.dynamicSamplingContext
        ? { ...meta, dynamicSamplingContext: walk(meta.dynamicSamplingContext, ancestors, key) }
        : meta;
      continue;
    }
    const headerAttribute = HEADER_ATTRIBUTE.exec(key);
    if (headerAttribute && !isSafeHeader(headerAttribute[1]!)) continue;
    if (BODY_ATTRIBUTE.test(key) || IP_KEYS.has(key) || key === "cookies") continue;
    if (key === "data" && (parentKey === "request" || value.method)) continue;
    if (URL_KEYS.has(key) && typeof v === "string") {
      out[key] = scrubString(stripQueryParams(v));
      continue;
    }
    if (QUERY_KEYS.has(key)) {
      out[key] = stripQueryString(v);
      continue;
    }
    if (key === "headers" && v && typeof v === "object" && !Array.isArray(v)) {
      const headers: Record<string, unknown> = {};
      for (const [hk, hv] of Object.entries(v as Record<string, unknown>)) {
        if (isSafeHeader(hk)) headers[hk] = walk(hv, ancestors, key);
      }
      out[key] = headers;
      continue;
    }
    out[key] = walk(v, ancestors, key);
  }
  return out;
}

function scrubParam(key: string, value: unknown): unknown {
  if (PII_QUERY_PARAMS.has(key.toLowerCase())) return REDACTED;
  return typeof value === "string" ? scrubString(value) : scrubPii(value);
}

// Values are scrubbed decoded, so a URL nested in a redirect parameter is
// matched whatever its encoding. Returns null if nothing changed.
function scrubSearchParams(params: URLSearchParams): string | null {
  let changed = false;
  const entries = [...params].map(([k, v]) => {
    const scrubbed = scrubParam(k, v) as string;
    if (scrubbed !== v) changed = true;
    return [k, scrubbed];
  });
  return changed ? new URLSearchParams(entries).toString() : null;
}

// A query string or fragment is a string (optionally with its leading ? or #),
// a {key: value} object, or [key, value] pairs.
function stripQueryString(v: unknown): unknown {
  if (typeof v === "string") {
    const lead = v.startsWith("?") || v.startsWith("#") ? v[0]! : "";
    return lead + (scrubSearchParams(new URLSearchParams(v.slice(lead.length))) ?? v.slice(lead.length));
  }
  if (Array.isArray(v)) {
    return v.map((pair) =>
      Array.isArray(pair) && typeof pair[0] === "string"
        ? [pair[0], scrubParam(pair[0], pair[1]), ...pair.slice(2)]
        : scrubPii(pair),
    );
  }
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, scrubParam(k, val)]));
  }
  return v;
}

export function stripQueryParams(url: string): string {
  try {
    const u = new URL(url, "https://placeholder.invalid");
    const search = scrubSearchParams(u.searchParams);
    if (search === null) return url;
    u.search = search;
    // Reconstruct in the original form if it was relative.
    if (url.startsWith("/")) {
      return u.pathname + u.search + u.hash;
    }
    return u.toString();
  } catch {
    return url;
  }
}
