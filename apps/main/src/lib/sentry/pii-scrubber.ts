// §25.5 / §26.13 — Sentry PII scrubbing.
//
// Used by instrumentation-client.ts and sentry.server.config.ts in the
// beforeSend, beforeSendTransaction and beforeBreadcrumb hooks. No imports and
// no Node-only APIs: the server config is also loaded in the edge runtime.
// Recursively walks the event JSON and:
//   • Redacts any field whose key is in PII_FIELD_NAMES (case-insensitive).
//   • In every string: redacts the values of PII_QUERY_PARAMS in query strings
//     and URL fragments, and the access token in TOKEN_PATH_PREFIXES routes
//     (request.url, Referer, breadcrumb from/to, span names and attributes).
//   • Drops credential headers (cookie, authorization, *-token, *-signature, ...)
//     from any headers object, and event.request.cookies.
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

// Lowercase header names, or name fragments, whose values are credentials.
const SENSITIVE_HEADER =
  /cookie|auth|token|secret|signature|api-?key|password|session|challenge/;

// Span attribute keys that hold a full URL / a bare query string.
const URL_KEYS = new Set(["url", "url.full", "http.url"]);
const QUERY_KEYS = new Set(["query_string", "http.query", "url.query"]);

const REDACTED = "[redacted]";
const REDACTED_ENCODED = encodeURIComponent(REDACTED);

const INLINE_PII_PARAM = new RegExp(
  `([?&#;](?:${[...PII_QUERY_PARAMS].join("|")})=)[^&#\\s"'<>]*`,
  "gi",
);
// The token route must start the path: at the start of the string, after
// whitespace or a quote, or after //host (no scheme pattern: it backtracks
// quadratically on long strings).
const PATH_TOKEN = new RegExp(
  `(^|[\\s"'(]|//[^/\\s?#"']+)(/(?:${TOKEN_PATH_PREFIXES.join("|")})/)[^/?#\\s"'<>]+`,
  "gi",
);

// Returns null (drop the event) if scrubbing throws: an unscrubbed event must
// never be sent, and a throw here would make Sentry send the error instead.
export function scrubPii<T>(value: T): T | null {
  try {
    return walk(value, new WeakSet()) as T;
  } catch {
    return null;
  }
}

function scrubString(s: string): string {
  return s
    .replace(INLINE_PII_PARAM, `$1${REDACTED_ENCODED}`)
    .replace(PATH_TOKEN, `$1$2${REDACTED}`);
}

function walk(value: unknown, ancestors: WeakSet<object>): unknown {
  if (typeof value === "string") return scrubString(value);
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) return "[Circular]";
  ancestors.add(value);

  if (Array.isArray(value)) {
    const arr = value.map((v) => walk(v, ancestors));
    ancestors.delete(value);
    return arr;
  }

  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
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
        ? { ...meta, dynamicSamplingContext: walk(meta.dynamicSamplingContext, ancestors) }
        : meta;
      continue;
    }
    if (URL_KEYS.has(key) && typeof v === "string") {
      out[key] = scrubString(stripQueryParams(v));
      continue;
    }
    if (QUERY_KEYS.has(key)) {
      out[key] = stripQueryString(v);
      continue;
    }
    if (key === "cookies") {
      continue;
    }
    if (key === "headers" && v && typeof v === "object" && !Array.isArray(v)) {
      const headers: Record<string, unknown> = {};
      for (const [hk, hv] of Object.entries(v as Record<string, unknown>)) {
        if (SENSITIVE_HEADER.test(hk.toLowerCase())) continue;
        headers[hk] = walk(hv, ancestors);
      }
      out[key] = headers;
      continue;
    }
    if (key === "data" && (value as Record<string, unknown>).method) {
      // event.request.data — body. Drop entirely.
      continue;
    }
    out[key] = walk(v, ancestors);
  }
  ancestors.delete(value);
  return out;
}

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
