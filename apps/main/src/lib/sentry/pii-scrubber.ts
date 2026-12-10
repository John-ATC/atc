// §25.5 / §26.13 — Sentry PII scrubbing.
//
// Used by instrumentation-client.ts and sentry.server.config.ts in the
// beforeSend, beforeSendTransaction and beforeBreadcrumb hooks. No imports and
// no Node-only APIs: the server config is also loaded in the edge runtime.
// Recursively walks the event JSON and:
//   • Redacts any field whose key is in PII_FIELD_NAMES (case-insensitive).
//   • Strips URL query params named in PII_QUERY_PARAMS from event.request.url,
//     event.request.query_string, breadcrumb URLs and span URL/query attributes.
//   • Drops credential headers (cookie, authorization, ...) from
//     event.request.headers, and event.request.cookies.
//   • Drops event.request.data (request body) unconditionally — operators
//     opt-in per handler by calling Sentry.setExtra after manual redaction.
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
  "code",
  "key",
  "signature",
]);

// Lowercase header names whose values are credentials.
const SENSITIVE_HEADERS = new Set([
  "cookie",
  "cookies",
  "set-cookie",
  "authorization",
  "proxy-authorization",
  "x-api-key",
]);

// Span attribute keys that hold a full URL / a bare query string.
const URL_KEYS = new Set(["url", "url.full", "http.url"]);
const QUERY_KEYS = new Set(["query_string", "http.query", "url.query"]);

const REDACTED = "[redacted]";

export function scrubPii<T>(value: T): T {
  return walk(value) as T;
}

function walk(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value;
  if (typeof value !== "object") return value;

  if (Array.isArray(value)) {
    return value.map((v) => walk(v));
  }

  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (PII_FIELD_NAMES.has(key.toLowerCase())) {
      out[key] = REDACTED;
      continue;
    }
    if (URL_KEYS.has(key) && typeof v === "string") {
      out[key] = stripQueryParams(v);
      continue;
    }
    if (QUERY_KEYS.has(key)) {
      out[key] = stripQueryString(v);
      continue;
    }
    if (key === "cookies") {
      continue;
    }
    if (key === "description" && typeof v === "string") {
      // http.client span descriptions embed the URL: "GET https://x/y?token=..."
      out[key] = v.replace(INLINE_PII_QUERY, `$1${REDACTED_ENCODED}`);
      continue;
    }
    if (key === "headers" && v && typeof v === "object" && !Array.isArray(v)) {
      const headers: Record<string, unknown> = {};
      for (const [hk, hv] of Object.entries(v as Record<string, unknown>)) {
        if (SENSITIVE_HEADERS.has(hk.toLowerCase())) continue;
        headers[hk] = hv;
      }
      out[key] = headers;
      continue;
    }
    if (key === "data" && (value as Record<string, unknown>).method) {
      // event.request.data — body. Drop entirely.
      continue;
    }
    out[key] = walk(v);
  }
  return out;
}

const REDACTED_ENCODED = encodeURIComponent(REDACTED);
const INLINE_PII_QUERY = new RegExp(
  `([?&](?:${[...PII_QUERY_PARAMS].join("|")})=)[^&\\s#]*`,
  "gi",
);

// request.query_string is a string, a {key: value} object, or [key, value] pairs.
function stripQueryString(v: unknown): unknown {
  if (typeof v === "string") {
    const params = new URLSearchParams(v);
    for (const key of [...params.keys()]) {
      if (PII_QUERY_PARAMS.has(key.toLowerCase())) params.set(key, REDACTED);
    }
    return params.toString();
  }
  if (Array.isArray(v)) {
    return v.map((pair) =>
      Array.isArray(pair) &&
      typeof pair[0] === "string" &&
      PII_QUERY_PARAMS.has(pair[0].toLowerCase())
        ? [pair[0], REDACTED]
        : pair,
    );
  }
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v).map(([k, val]) => [
        k,
        PII_QUERY_PARAMS.has(k.toLowerCase()) ? REDACTED : val,
      ]),
    );
  }
  return v;
}

export function stripQueryParams(url: string): string {
  try {
    const u = new URL(url, "https://placeholder.invalid");
    for (const param of [...u.searchParams.keys()]) {
      if (PII_QUERY_PARAMS.has(param.toLowerCase())) {
        u.searchParams.set(param, REDACTED);
      }
    }
    // Reconstruct in the original form if it was relative.
    if (url.startsWith("/")) {
      return u.pathname + u.search + u.hash;
    }
    return u.toString();
  } catch {
    return url;
  }
}
