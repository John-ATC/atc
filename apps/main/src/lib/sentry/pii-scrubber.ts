// §25.5 / §26.13 — Sentry PII scrubbing.
//
// Used by instrumentation-client.ts and sentry.server.config.ts in the
// beforeSend, beforeSendTransaction, beforeSendSpan and beforeBreadcrumb hooks,
// the last hooks before an error event, a transaction, a span or a breadcrumb
// is sent.
// No imports and no Node-only APIs: the server config also loads in the edge
// runtime. One recursive walk over the whole event. Where it can, it fails
// closed instead of matching names of known-bad fields:
//   • Every query-parameter value and every URL fragment (after a # in a word
//     that looks like a URL) is dropped, in every string and in every
//     query_string / http.query / url.query form. Only the
//     pagination and column-list parameters in KEEP_VALUE_PARAMS keep a value,
//     and only one shaped like an identifier or number.
//   • Headers are allow-listed (SAFE_HEADERS), both as `headers` objects and as
//     the per-header span attributes the SDK adds to transactions.
//   • Client IP addresses, request.cookies, the request body (request.data),
//     body span attributes and AI prompt/response span attributes are dropped;
//     a `user` object keeps only its id.
// Name- and pattern-based on top of that (it cannot be fail-closed):
//   • Values of keys whose name contains a credential or personal-data word
//     (SENSITIVE_NAME), at any depth, also in text as name=value, "name": value
//     and `name: value`.
//   • Email addresses in any string; URL userinfo (user:pass@); the access token
//     in TOKEN_PATH_PREFIXES routes (paths are kept), also percent-encoded.
//   • Values of aria-label, title, alt, name, placeholder and data-* attributes
//     in DOM selector strings.
//
// Exported standalone so it can be unit-tested without the Sentry SDK.

const REDACTED = "[redacted]";
const REDACTED_ENCODED = encodeURIComponent(REDACTED);

// Substrings (case-insensitive; keys are matched with - . and spaces read as _).
const SENSITIVE_NAME = [
  "passw",
  "secret",
  "token(?!s|_?count|i[sz])",
  "authoriz",
  "cookie",
  "session",
  "credential",
  "signature",
  "(?:api|private|secret|access|signing|encryption|client)_?key",
  "e_?mail",
  "phone",
  "mobile",
  "(?:first|last|full|middle|given|family|legal|display|contact|customer|passenger|travell?er|user)_?name",
  "nick_?name",
  "surname",
  "birth",
  "passport",
  "(?<!server_|host_)address",
  "tax_?id",
  "credit_?card",
  "card_?number",
  "cvv",
  "iban",
  "(?:account|routing)_?number",
  "(?<![a-z0-9])(?:dob|ssn|otp|pin|sig)(?![a-z0-9])",
].join("|");
const SENSITIVE_KEY = new RegExp(SENSITIVE_NAME, "i");

// Query parameters set by app code to pagination numbers or column lists
// (supabase-js .range/.limit/.order/.select; the app's list routes). Their
// values keep debugging value and only survive if identifier- or number-shaped.
const KEEP_VALUE_PARAMS = new Set(["limit", "offset", "page", "page_size", "order", "select"]);
const SAFE_PARAM_VALUE = /^[A-Za-z0-9_.,:()*!-]{0,200}$/;
// A parameter name kept as written; any other name is itself treated as data.
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_.[\]-]{0,63}$/;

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
// IP addresses: user.ip_address, http.client_ip, client.address, net.peer.ip,
// net.sock.peer.addr, network.peer.address, net.host.ip, source.address, …
const IP_KEY =
  /(?:^|[._])(?:ip|ip_address|client_ip)$|\.(?:peer|host)\.addr$|(?:^|[._])(?:client|peer|source|destination|local)\.address$/i;

// AI spans (openai/anthropic integrations): prompt and response content is off
// by SDK default; if it is ever turned on, only these and numbers stay.
const SAFE_AI_ATTRIBUTE =
  /^gen_ai\.(?:system|operation\.name|(?:request|response)\.model|response\.(?:id|finish_reasons|stop_reason|object|streaming)|request\.(?:stream|encoding_format)|tool\.(?:name|type|call\.id)|agent\.name|function_id|pipeline\.name)$/;

// Keys holding a bare query string (no leading ?) or fragment (no #).
const QUERY_KEYS = new Set(["query_string", "http.query", "url.query"]);
const FRAGMENT_KEYS = new Set(["http.fragment", "url.fragment"]);
// Source lines the SDK reads from the deployed files (stack frame context).
const SOURCE_CONTEXT_KEYS = new Set(["context_line", "pre_context", "post_context"]);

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

// The token route must start the path: at the start of the string, after
// whitespace, a quote or `=`, or after //host (no scheme pattern: it
// backtracks quadratically on long strings).
const TOKEN_PATH_PATTERNS: RegExp[] = [0, 1, 2].map((d) => {
  const slash = enc("/", d);
  const prefixes = TOKEN_PATH_PREFIXES.map((p) => p.split("/").join(slash)).join("|");
  return new RegExp(
    `(^|[\\s"'(=]|%3D|%253D|${slash}${slash}(?:${until(d, ["/"])}[^/\\s?#"'&])+)` +
      `(${slash}(?:${prefixes})${slash})(?:${until(d, ["/", "?", "#", "&"])}[^/?#&\\s"'<>])+`,
    "gi",
  );
});

// Each pattern below starts at a literal, or at the start of a run of its
// character class (lookbehind), so no run is rescanned: linear time on any input.
const DELIM = `\\s"'<>\``;
// //user:pass@host → //host
const USERINFO = new RegExp(`//[^/?#${DELIM}]*@`, "g");
// ?query[#fragment]. `?.`, `?:` and `a ? b` are code, not URLs.
const URL_TAIL = new RegExp(`\\?(?![${DELIM}.?:)(,;]|$)[^${DELIM}]*`, "g");
// A word containing #: the part after # is a fragment only if the word looks
// like a URL (URL_LIKE), so `Foo#bar`, `ul#nav` and `this.#z` stay as written.
const HASH_WORD = new RegExp(`(?<![^${DELIM}])([^${DELIM}#]*)#([^${DELIM}]*)`, "g");
// A trailing = in the fragment is a selector's [attr=" (the word ends at the quote).
const URL_LIKE = /[/:=&%@?]/;
const URL_LIKE_FRAGMENT = /[/:&%@?]|=(?!$)/;
// DOM selectors the browser SDK builds (htmlTreeAsString) carry attribute values
// that hold people's names: button[aria-label="Role for <name>"]. The value runs
// to the next `"]` (the SDK does not escape quotes), else to the end.
const SELECTOR_ATTRIBUTE = /\[(?:aria-label|title|alt|name|placeholder|data-[\w-]+)="/gi;
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+(?:@|%40|%2540)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z][A-Za-z0-9-]+/g;
// name=value and "name": value in free text (logs, messages); the name is
// checked in code so the pattern itself never backtracks into the run.
const TEXT_PAIR = new RegExp(`(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+=)([^&;,${DELIM}]*)`, "g");
const JSON_PAIR = /("([A-Za-z0-9_.-]+)"\s*:\s*)("(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*)/g;
// name: value (log lines, error text); one word, or an auth scheme and one word.
const COLON_PAIR = new RegExp(
  `(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)([ \\t]*:[ \\t]*)((?:(?:Bearer|Basic|Token|Digest)[ \\t]+)?[^\\s,;}${DELIM}]+)`,
  "gi",
);

let warnedOnFailure = false;

// Returns null (drop the event) if scrubbing throws: an unscrubbed event must
// never be sent, and a throw here would make Sentry send the error instead.
export function scrubPii<T>(value: T): T | null {
  try {
    return walk(value, new WeakSet(), undefined) as T;
  } catch {
    warnOnce();
    return null;
  }
}

// For beforeSendSpan. The SDK sends the original span when this hook returns
// null, so it never does: if the walk throws, only the span's ids and timing
// are kept and its name and attributes are replaced.
export function scrubSpan<T extends object>(span: T): T {
  try {
    const out = walk(span, new WeakSet(), undefined);
    if (out && typeof out === "object" && !Array.isArray(out)) return out as T;
  } catch {
    warnOnce();
  }
  return blankSpan(span) as T;
}

const SPAN_STRUCTURE_KEYS = [
  "span_id",
  "trace_id",
  "parent_span_id",
  "segment_id",
  "start_timestamp",
  "timestamp",
  "end_timestamp",
  "status",
  "op",
  "origin",
  "is_segment",
];
const SPAN_SCRUB_FAILED = "[span redacted: scrubber failed]";

function blankSpan(span: object): Record<string, unknown> {
  // Legacy SpanJSON carries description + data, a streamed span name + attributes.
  const out: Record<string, unknown> = { description: SPAN_SCRUB_FAILED, name: SPAN_SCRUB_FAILED, data: {}, attributes: {} };
  for (const key of SPAN_STRUCTURE_KEYS) {
    try {
      const v = (span as Record<string, unknown>)[key];
      if (typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && /^[\w.:-]{0,64}$/.test(v))) {
        out[key] = v;
      }
    } catch {
      // A throwing getter: leave the field out.
    }
  }
  return out;
}

function warnOnce(): void {
  // Once per process: the warning's own console breadcrumb comes back here.
  if (!warnedOnFailure) {
    warnedOnFailure = true;
    console.warn("[sentry] PII scrubber failed; event dropped or span blanked");
  }
}

function scrubString(s: string): string {
  let out = blankSelectorAttributes(s.replace(USERINFO, "//"))
    .replace(JSON_PAIR, (m, lead: string, name: string) => (isSensitiveKey(name) ? `${lead}"${REDACTED}"` : m))
    .replace(TEXT_PAIR, (m, name: string, value: string) =>
      value && isSensitiveKey(name.slice(0, -1)) ? name + REDACTED : m,
    )
    .replace(COLON_PAIR, (m, name: string, sep: string) => (isSensitiveKey(name) ? name + sep + REDACTED : m))
    .replace(HASH_WORD, (m, before: string, after: string) =>
      after && (URL_LIKE.test(before) || URL_LIKE_FRAGMENT.test(after)) ? `${before}#${REDACTED_ENCODED}` : m,
    )
    .replace(URL_TAIL, scrubUrlTail);
  for (const re of TOKEN_PATH_PATTERNS) out = out.replace(re, `$1$2${REDACTED}`);
  return out.replace(EMAIL, REDACTED);
}

// Each match resumes after the previous value: linear time.
function blankSelectorAttributes(s: string): string {
  SELECTOR_ATTRIBUTE.lastIndex = 0;
  let out = "";
  let from = 0;
  for (let m = SELECTOR_ATTRIBUTE.exec(s); m; m = SELECTOR_ATTRIBUTE.exec(s)) {
    const start = SELECTOR_ATTRIBUTE.lastIndex;
    const end = s.indexOf('"]', start);
    out += s.slice(from, start) + REDACTED;
    if (end === -1) return out;
    from = end;
    SELECTOR_ATTRIBUTE.lastIndex = end + 2;
  }
  return out + s.slice(from);
}

function scrubUrlTail(tail: string): string {
  const hash = tail.indexOf("#");
  if (hash === -1) return `?${scrubQuery(tail.slice(1))}`;
  return `?${scrubQuery(tail.slice(1, hash))}${hash < tail.length - 1 ? `#${REDACTED_ENCODED}` : "#"}`;
}

function scrubQuery(query: string): string {
  return query
    .split(/([&;])/)
    .map((piece, i) => (i % 2 ? piece : scrubParamPiece(piece)))
    .join("");
}

function scrubParamPiece(piece: string): string {
  if (piece === "") return piece;
  const eq = piece.indexOf("=");
  const name = eq === -1 ? piece : piece.slice(0, eq);
  if (!isParamName(name)) return REDACTED_ENCODED;
  if (eq === -1 || eq === piece.length - 1) return piece;
  const value = piece.slice(eq + 1);
  return `${name}=${keepsValue(name, value) ? value : REDACTED_ENCODED}`;
}

// Undoes up to three rounds of percent-encoding; null if malformed.
function decode(s: string): string | null {
  let out = s;
  for (let i = 0; i < 3 && out.includes("%"); i++) {
    try {
      out = decodeURIComponent(out);
    } catch {
      return null;
    }
  }
  return out.replace(/\+/g, " ");
}

function isParamName(name: string): boolean {
  const decoded = decode(name);
  return decoded !== null && PARAM_NAME.test(decoded);
}

function keepsValue(name: string, value: unknown): boolean {
  if (typeof value !== "string" || !KEEP_VALUE_PARAMS.has(decode(name)?.toLowerCase() ?? "")) return false;
  const decoded = decode(value);
  return decoded !== null && SAFE_PARAM_VALUE.test(decoded);
}

// A query string is a string (optionally with its leading ?), a {key: value}
// object, or [key, value] pairs.
function scrubQueryValue(v: unknown): unknown {
  if (typeof v === "string") return v.startsWith("?") ? `?${scrubQuery(v.slice(1))}` : scrubQuery(v);
  const param = (k: string, val: unknown): [string, unknown] =>
    isParamName(k) ? [k, keepsValue(k, val) ? val : REDACTED] : [REDACTED, REDACTED];
  if (Array.isArray(v)) {
    return v.map((pair) =>
      Array.isArray(pair) && typeof pair[0] === "string" ? param(pair[0], pair[1]) : REDACTED,
    );
  }
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, val]) => param(k, val)));
  return v;
}

function isSafeHeader(name: string): boolean {
  return SAFE_HEADERS.has(name.toLowerCase().replace(/_/g, "-"));
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key.replace(/[-. ]/g, "_"));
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
    if (headerAttribute) {
      if (isSafeHeader(headerAttribute[1]!)) out[key] = walk(v, ancestors, key);
      continue;
    }
    if (BODY_ATTRIBUTE.test(key) || IP_KEY.test(key) || key === "cookies") continue;
    if (key.startsWith("gen_ai.") && typeof v !== "number" && typeof v !== "boolean" && !SAFE_AI_ATTRIBUTE.test(key)) {
      continue;
    }
    if (key === "data" && (parentKey === "request" || value.method)) continue;
    // The app never calls setUser; if it ever does, only the opaque id is sent.
    if (parentKey === "user" && key !== "id") {
      if (v != null) out[key] = REDACTED;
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
    const outKey = scrubString(key);
    if (isSensitiveKey(key)) {
      // A boolean or null says whether a value exists, not what it is.
      out[outKey] = typeof v === "boolean" || v == null ? v : REDACTED;
    } else if (QUERY_KEYS.has(key)) {
      out[outKey] = scrubQueryValue(v);
    } else if (FRAGMENT_KEYS.has(key)) {
      out[outKey] = v === "" || v === "#" ? v : `${typeof v === "string" && v.startsWith("#") ? "#" : ""}${REDACTED_ENCODED}`;
    } else if (parentKey === "frames" && SOURCE_CONTEXT_KEYS.has(key)) {
      out[outKey] = v;
    } else {
      out[outKey] = walk(v, ancestors, key);
    }
  }
  return out;
}
