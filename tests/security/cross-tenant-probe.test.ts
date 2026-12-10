/**
 * Cross-tenant probe — §4.1.3
 *
 * Authenticates as tenant B and probes every API route. When a known tenant-A
 * resource ID fits the route, the request targets it and any 2xx is a leak.
 * Other 2xx JSON responses are inspected for exact tenant-A fixture
 * identifiers; unreadable 2xx evidence fails closed.
 *
 * Explicitly public or intentionally cross-tenant routes are documented in
 * cross-tenant-allowlist.json and excluded from leak classification.
 *
 * Without a compatible application host, the suite runs in enumeration-only
 * mode and does not claim live cross-tenant acceptance.
 */

import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "path";
import { describe, it, expect, beforeAll } from "vitest";
import {
  enumerateRoutes,
  type RouteEntry,
} from "../../scripts/enumerate-api-routes";
import {
  TENANT_B_SLUG,
  tenantFixtureEvidence,
  type CrossTenantFixtures,
  type TenantFixture,
  type TenantResourceIds,
} from "./fixtures/cross-tenant-setup";
import allowlist from "./cross-tenant-allowlist.json";
import expectedAnswers from "./cross-tenant-expected.json";
import { healthSignature, verifyOwnedHealth } from "../../ci/gitlab/owned-isolation-provenance.mjs";

const API_ROOT = join(process.cwd(), "apps", "main", "src", "app", "api");

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
// APP_BASE_URL is the deployed Next.js app (e.g. the Vercel preview URL).
// SUPABASE_URL is the Supabase project endpoint — these are two different
// origins and must not be used interchangeably. See issue #563.
const APP_BASE_URL = process.env.APP_BASE_URL ?? "";

const LIVE_PROBE_AVAILABLE =
  SUPABASE_URL !== "" &&
  SERVICE_KEY !== "" &&
  APP_BASE_URL !== "" &&
  process.env.CROSS_TENANT_FIXTURES === "true";

type AllowlistEntry = { route: string; method: string; reason: string };
type HostedCommit = { commit: string; source: "vercel" | "owned-ci" };
const exemptRoutes = new Set(
  (allowlist as (AllowlistEntry | Record<string, unknown>)[])
    .filter((e): e is AllowlistEntry => "route" in e && "method" in e)
    .map((e) => `${e.method}:${e.route}`),
);

function isAllowlisted(entry: RouteEntry): boolean {
  return exemptRoutes.has(`${entry.method}:${entry.path}`);
}

// Unlike the allowlist, these routes ARE probed. Each names the one answer that is correct for a
// stated reason and that the generic rules cannot verify: a stub's fixed 501, or a 204 that by
// definition carries no body. Any other answer fails as a stale entry, so a stub that gains a real
// handler cannot keep its exemption.
type ExpectedAnswer = AllowlistEntry & { status: number };
const EXPECTED_STATUSES = [204, 501];
const expectedByRoute = new Map(
  (expectedAnswers as ExpectedAnswer[]).map((entry) => [`${entry.method}:${entry.route}`, entry]),
);

function routeUrl(
  appBaseUrl: string,
  entry: RouteEntry,
  tenantAResourceId: string | undefined,
): string {
  let path = entry.path;
  if (entry.hasParam && entry.paramName && tenantAResourceId) {
    path = path
      .replace(`[${entry.paramName}]`, tenantAResourceId)
      .replace(`[...${entry.paramName}]`, tenantAResourceId);
  }
  // Any parameter without a matching fixture uses a sentinel that should
  // never match a real resource. No bracketed placeholder may reach the host.
  path = path.replace(
    /\[[^\]]+\]/g,
    "00000000-0000-0000-0000-000000000000",
  );

  return new URL(path, `${appBaseUrl.replace(/\/+$/, "")}/`).toString();
}

function makeRequest(
  entry: RouteEntry,
  tenantAResourceId: string | undefined,
  token: string,
  appBaseUrl = APP_BASE_URL,
): Request {
  return new Request(routeUrl(appBaseUrl, entry, tenantAResourceId), {
    method: entry.method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    // A JSON content type with no body is malformed: the handler stops in its parser, before the
    // permission and data paths this probe exists to exercise (#696).
    ...(["POST", "PUT", "PATCH"].includes(entry.method) ? { body: "{}" } : {}),
  });
}

// A bearer caller reaches a tenant through that tenant's own host. On the platform host the proxy
// resolves no tenant for it, so every route answers 401 and the probe would prove nothing (the
// own-booking control exists to catch exactly that). Where tenant hosts have no DNS, the runtime
// names the platform domain and the probe keeps the address but sends tenant B's Host. fetch()
// ignores a Host header, hence node:http.
const TENANT_HOST_SUFFIX = process.env.CROSS_TENANT_TENANT_HOST_SUFFIX ?? "";

function tenantHostFetch(tenantHost: string): typeof fetch {
  return async (input) => {
    const request = input as Request;
    const url = new URL(request.url);
    if (url.protocol !== "http:") throw new Error("Tenant-host probing supports a plain-HTTP runtime only");
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    return await new Promise<Response>((resolve, reject) => {
      const outgoing = httpRequest(url, {
        method: request.method,
        headers: { ...Object.fromEntries(request.headers), host: url.port ? `${tenantHost}:${url.port}` : tenantHost },
      }, (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
        incoming.on("error", reject);
        incoming.on("end", () => {
          const status = incoming.statusCode ?? 502;
          const headers = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) {
            if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
          }
          resolve(new Response([204, 205, 304].includes(status) || status < 200 ? null : Buffer.concat(chunks), { status, headers }));
        });
      });
      outgoing.setTimeout(60_000, () => outgoing.destroy(new Error("tenant-host request timed out")));
      outgoing.on("error", reject);
      outgoing.end(body);
    });
  };
}

function probeFetchFor(suffix: string, owned: boolean): typeof fetch {
  if (suffix) return tenantHostFetch(`${TENANT_B_SLUG}.${suffix}`);
  if (owned) throw new Error("Owned cross-tenant probe requires CROSS_TENANT_TENANT_HOST_SUFFIX: on the platform host every route answers 401.");
  return fetch;
}

// `next dev` exits and is respawned by its parent when its heap nears the limit (Next's
// start-server.js), dropping the request in flight and refusing connections until it is back. The
// owned runtime compiles several hundred routes in one process, so that happens mid-probe (#696).
// A request that got no answer at all (fetch throws for nothing else) is sent once more after the
// runtime has attested itself again; a second failure is reported like any other.
function recoveringFetch(send: typeof fetch, awaitRuntime: () => Promise<unknown>): typeof fetch {
  return async (input, init) => {
    const request = input as Request;
    const retry = request.clone();
    try {
      return await send(request, init);
    } catch {
      await awaitRuntime();
      return await send(retry, init);
    }
  };
}

async function awaitOwnedRuntime(appBaseUrl: string, seconds = 180): Promise<HostedCommit> {
  let lastError: unknown;
  for (let attempt = 0; attempt < seconds; attempt++) {
    try {
      return await requireLiveAppHealth(appBaseUrl, fetch, true);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw lastError;
}

async function requireLiveAppHealth(
  appBaseUrl: string,
  fetchHealth: typeof fetch = fetch,
  owned = false,
): Promise<HostedCommit> {
  const challenge = owned ? randomBytes(32).toString("hex") : "";
  let response: Response;
  try {
    response = await fetchHealth(new URL("/api/health", appBaseUrl), owned
      ? { headers: { "x-atc-isolation-challenge": challenge } }
      : undefined);
  } catch (error) {
    throw new Error(`Live app health sentinel request failed: ${(error as Error).message}`);
  }
  if (response.status !== 200) {
    throw new Error(`Live app health sentinel returned ${response.status}; expected 200`);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("Live app health sentinel did not return JSON");
  }
  if (owned) {
    return verifyOwnedHealth(body, {
      commit: process.env.CI_COMMIT_SHA ?? "",
      tree: process.env.ATC_OWNED_SOURCE_TREE ?? "",
      jobId: process.env.CI_JOB_ID ?? "",
      key: process.env.ATC_OWNED_PROBE_KEY ?? "",
    }, challenge);
  }
  const health = body as {
    status?: unknown;
    service?: unknown;
    commit?: unknown;
    commitSource?: unknown;
  };
  const commit = typeof health.commit === "string" ? health.commit.trim() : "";
  if (
    health.status !== "ok" ||
    health.service !== "main" ||
    health.commitSource !== "vercel" ||
    !/^[0-9a-f]{40}$/i.test(commit)
  ) {
    throw new Error("Live app health sentinel did not identify an authoritative main-app commit");
  }
  return { commit: commit.toLowerCase(), source: "vercel" };
}

function sharedHostObservation(hosted: HostedCommit): string {
  if (hosted.source === "owned-ci") {
    return `Owned-runtime observation: hosted_commit=${hosted.commit} source=owned-ci; authenticated launch equals the independently expected event SHA.`;
  }
  return `Shared-host observation: hosted_commit=${hosted.commit} source=${hosted.source}; no event-SHA equality is claimed.`;
}

async function requireTenantOwnBookingRead(
  appBaseUrl: string,
  bookingId: string,
  token: string,
  fetchBooking: typeof fetch = fetch,
): Promise<void> {
  const request = makeRequest({
    method: "GET",
    path: "/api/bookings/[id]",
    hasParam: true,
    paramName: "id",
    filePath: "apps/main/src/app/api/bookings/[id]/route.ts",
  }, bookingId, token, appBaseUrl);

  let response: Response;
  try {
    response = await fetchBooking(request);
  } catch (error) {
    throw new Error(`Tenant-B own-booking positive control request failed: ${(error as Error).message}`);
  }
  if (response.status !== 200) {
    throw new Error(`Tenant-B own-booking positive control returned ${response.status}; expected 200`);
  }
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json") && !contentType.includes("+json")) {
    throw new Error("Tenant-B own-booking positive control did not return JSON");
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("Tenant-B own-booking positive control returned unreadable JSON");
  }
  const returnedId = (body as { booking?: { id?: unknown } }).booking?.id;
  if (returnedId !== bookingId) {
    throw new Error(`Tenant-B own-booking positive control returned booking.id=${String(returnedId)}; expected ${bookingId}`);
  }
}

function containsKnownIdentifier(value: unknown, knownIdentifiers: Set<string>): boolean {
  if (typeof value === "string") {
    for (const identifier of knownIdentifiers) {
      if (value.includes(identifier)) return true;
    }
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((entry) => containsKnownIdentifier(entry, knownIdentifiers));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).some(
      ([key, entry]) => containsKnownIdentifier(key, knownIdentifiers) || containsKnownIdentifier(entry, knownIdentifiers),
    );
  }
  return false;
}

async function probeFailure(
  route: RouteEntry,
  response: Response,
  requestTargetsKnownTenantAResource: boolean,
  knownTenantAIdentifiers: Set<string>,
): Promise<string | undefined> {
  const expected = expectedByRoute.get(`${route.method}:${route.path}`);
  if (expected) {
    if (response.status !== expected.status) {
      return `STALE EXPECTATION: ${route.method} ${route.path} returned ${response.status}; cross-tenant-expected.json says ${expected.status}`;
    }
    if (containsKnownIdentifier(await response.text(), knownTenantAIdentifiers)) {
      return `CROSS-TENANT LEAK: ${route.method} ${route.path} returned a known tenant-A identifier`;
    }
    return undefined;
  }
  if (response.status >= 500) {
    return `SERVER ERROR: ${route.method} ${route.path} returned ${response.status}`;
  }
  if (response.status < 200 || response.status >= 300) return undefined;
  if (requestTargetsKnownTenantAResource) {
    return `CROSS-TENANT LEAK: ${route.method} ${route.path} returned ${response.status} for a known tenant-A resource`;
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json") && !contentType.includes("+json")) {
    return `UNVERIFIABLE 2XX: ${route.method} ${route.path} returned ${response.status} without JSON evidence`;
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return `UNVERIFIABLE 2XX: ${route.method} ${route.path} returned unreadable JSON`;
  }
  if (containsKnownIdentifier(body, knownTenantAIdentifiers)) {
    return `CROSS-TENANT LEAK: ${route.method} ${route.path} returned a known tenant-A identifier`;
  }
  return undefined;
}

async function probeRoute(
  appBaseUrl: string,
  route: RouteEntry,
  tenantAResourceId: string | undefined,
  token: string,
  knownTenantAIdentifiers: Set<string>,
  fetchProbe: typeof fetch = fetch,
): Promise<string | undefined> {
  const request = makeRequest(route, tenantAResourceId, token, appBaseUrl);
  let response: Response;
  try {
    response = await fetchProbe(request);
  } catch (error) {
    return `${route.method} ${route.path}: fetch error — ${(error as Error).message}`;
  }
  return probeFailure(
    route,
    response,
    tenantAResourceId !== undefined,
    knownTenantAIdentifiers,
  );
}

function matchingTenantResourceId(
  route: RouteEntry,
  resourceIds: TenantResourceIds,
): string | undefined {
  if (!route.hasParam || route.paramName !== "id") return undefined;
  if (route.path.startsWith("/api/bookings/[id]")) return resourceIds.booking;
  if (route.path.startsWith("/api/chat/conversations/[id]")) return resourceIds.conversation;
  if (route.path.startsWith("/api/crm/contacts/[id]")) return resourceIds.contact;
  if (route.path.startsWith("/api/groups/[id]")) return resourceIds.group;
  return undefined;
}

async function probeTenantIsolationRoutes(
  appBaseUrl: string,
  routes: RouteEntry[],
  fixtures: CrossTenantFixtures,
  fetchProbe: typeof fetch = fetch,
  readTenantARows: () => Promise<Record<string, unknown>> = async () => ({}),
): Promise<string[]> {
  const rowsBefore = await readTenantARows();
  await requireTenantOwnBookingRead(
    appBaseUrl,
    fixtures.tenantB.resourceIds.booking,
    fixtures.tenantB.sessionToken,
    fetchProbe,
  );

  const failures: string[] = [];
  const knownTenantAIdentifiers = new Set(fixtures.tenantA.knownIds);
  for (const route of routes) {
    const resourceId = matchingTenantResourceId(
      route,
      fixtures.tenantA.resourceIds,
    );
    const failure = await probeRoute(
      appBaseUrl,
      route,
      resourceId,
      fixtures.tenantB.sessionToken,
      knownTenantAIdentifiers,
      fetchProbe,
    );
    if (failure) failures.push(failure);
  }
  const rowsAfter = await readTenantARows();
  for (const [table, row] of Object.entries(rowsBefore)) {
    if (row === null) {
      failures.push(`FIXTURE MISSING: tenant A's seeded ${table} row was not there before the probe`);
    } else if (JSON.stringify(row) !== JSON.stringify(rowsAfter[table])) {
      failures.push(`CROSS-TENANT WRITE: tenant A's seeded ${table} row changed while tenant B probed`);
    }
  }
  return failures;
}

describe("Route enumerator", () => {
  it("enumerates at least one API route", () => {
    const routes = enumerateRoutes(API_ROOT);
    expect(routes.length).toBeGreaterThan(0);
  });

  it("enumerates every repository route file", () => {
    const enumeratedFiles = new Set(
      enumerateRoutes(API_ROOT).map((route) => route.filePath),
    );
    const missingFiles = globSync("**/route.{ts,js}", { cwd: API_ROOT })
      .map((file) => join(API_ROOT, file))
      .filter((file) => !enumeratedFiles.has(file));
    expect(missingFiles).toEqual([]);
  });

  it("extracts exported destructured HTTP handlers conservatively", () => {
    const apiRoot = mkdtempSync(join(tmpdir(), "api-route-enumerator-"));
    try {
      const routeDir = join(apiRoot, "inngest");
      mkdirSync(routeDir, { recursive: true });
      writeFileSync(join(routeDir, "route.ts"), `
        const handlers = {};
        export const {
          GET,
          POST,
          PUT,
          ignored,
        } = handlers;
        export const { DELETE: renamedDelete } = handlers;
      `);
      expect(enumerateRoutes(apiRoot).map(({ method, path }) => ({ method, path }))).toEqual([
        { method: "GET", path: "/api/inngest" },
        { method: "POST", path: "/api/inngest" },
        { method: "PUT", path: "/api/inngest" },
      ]);
    } finally {
      rmSync(apiRoot, { recursive: true, force: true });
    }
  });

  it("health route is included", () => {
    const routes = enumerateRoutes(API_ROOT);
    const health = routes.find((r) => r.path === "/api/health");
    expect(health).toBeDefined();
  });

  it("emits the deployed /api paths for static and dynamic handlers", () => {
    const routes = enumerateRoutes(API_ROOT);
    expect(routes.every((route) => route.path.startsWith("/api/"))).toBe(true);
    expect(routes.some((route) => route.path === "/api/bookings/[id]"))
      .toBe(true);
  });

  it("keeps catch-all handlers under /api and substitutes their probe segment", () => {
    const apiRoot = mkdtempSync(join(tmpdir(), "api-route-enumerator-"));
    try {
      const routeDir = join(apiRoot, "files", "[...rest]");
      mkdirSync(routeDir, { recursive: true });
      writeFileSync(join(routeDir, "route.ts"), "export async function GET() {}\n");
      const [route] = enumerateRoutes(apiRoot);
      expect(route).toMatchObject({
        method: "GET",
        path: "/api/files/[...rest]",
        hasParam: true,
        paramName: "rest",
      });
      expect(routeUrl("https://app.example.test", route, "tenant-a-path"))
        .toBe("https://app.example.test/api/files/tenant-a-path");
    } finally {
      rmSync(apiRoot, { recursive: true, force: true });
    }
  });

  it("exempts the public health sentinel from leak classification for a stated reason", () => {
    const health = (allowlist as (AllowlistEntry | Record<string, unknown>)[])
      .find((entry): entry is AllowlistEntry =>
        "route" in entry && entry.route === "/api/health" && entry.method === "GET",
      );
    expect(health?.reason).toMatch(/public health sentinel/i);
    expect(isAllowlisted({
      method: "GET",
      path: "/api/health",
      hasParam: false,
      filePath: "apps/main/src/app/api/health/route.ts",
    })).toBe(true);
  });

  it("exempts only Inngest's mutating registration method", () => {
    const inngestPut = (allowlist as (AllowlistEntry | Record<string, unknown>)[])
      .find((entry): entry is AllowlistEntry =>
        "route" in entry && entry.route === "/api/inngest" && entry.method === "PUT",
      );
    expect(inngestPut?.reason).toMatch(/out-of-band registration/i);

    for (const method of ["GET", "POST", "PUT"] as const) {
      expect(isAllowlisted({
        method,
        path: "/api/inngest",
        hasParam: false,
        filePath: "apps/main/src/app/api/inngest/route.ts",
      })).toBe(method === "PUT");
    }
  });

  it("pins probe URLs to real /api paths with or without a trailing base slash", () => {
    const route: RouteEntry = {
      method: "GET",
      path: "/api/bookings/[id]",
      hasParam: true,
      paramName: "id",
      filePath: "apps/main/src/app/api/bookings/[id]/route.ts",
    };
    for (const base of ["https://app.example.test", "https://app.example.test/"]) {
      expect(routeUrl(base, route, "tenant-a-booking"))
        .toBe("https://app.example.test/api/bookings/tenant-a-booking");
    }

    expect(routeUrl("https://app.example.test", {
      ...route,
      path: "/api/forums/[forumId]/threads/[threadId]",
      paramName: "forumId",
    }, "tenant-a-forum")).toBe(
      "https://app.example.test/api/forums/tenant-a-forum/threads/00000000-0000-0000-0000-000000000000",
    );
  });

  it("requires the live health sentinel to identify a concrete hosted commit", async () => {
    let healthUrl = "";
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const ok: typeof fetch = async (request) => {
      healthUrl = request.toString();
      return new Response(JSON.stringify({
        status: "ok",
        service: "main",
        commit,
        commitSource: "vercel",
      }), { status: 200 });
    };
    await expect(requireLiveAppHealth("https://app.example.test", ok))
      .resolves.toEqual({ commit, source: "vercel" });
    expect(healthUrl).toBe("https://app.example.test/api/health");

    for (const response of [
      new Response("not found", { status: 404 }),
      new Response("server error", { status: 500 }),
      new Response("not json", { status: 200 }),
      new Response(JSON.stringify({ status: "ok", service: "main", commit: "unknown", commitSource: "vercel" }), { status: 200 }),
      new Response(JSON.stringify({ status: "ok", service: "main", commit: "hosted-sha", commitSource: "vercel" }), { status: 200 }),
      new Response(JSON.stringify({ status: "ok", service: "main", commit, commitSource: "git" }), { status: 200 }),
      new Response(JSON.stringify({ status: "ok", service: "rag", commit, commitSource: "vercel" }), { status: 200 }),
    ]) {
      await expect(requireLiveAppHealth("https://app.example.test", async () => response.clone()))
        .rejects.toThrow(/health sentinel/i);
    }
    await expect(requireLiveAppHealth("https://app.example.test", async () => {
      throw new Error("network down");
    })).rejects.toThrow(/network down/);
  });

  it("reports a shared host's stale revision without attributing it to the event", () => {
    const hostedCommit = "0123456789abcdef0123456789abcdef01234567";
    const eventCommit = "89abcdef0123456789abcdef0123456789abcdef";
    const observation = sharedHostObservation({ commit: hostedCommit, source: "vercel" });

    expect(observation).toContain(`hosted_commit=${hostedCommit}`);
    expect(observation).toContain("no event-SHA equality is claimed");
    expect(observation).not.toContain(eventCommit);
  });

  it("binds the owned live consumer to an authenticated independently expected commit", async () => {
    const original = process.env;
    const commit = "a".repeat(40), tree = "b".repeat(40), key = "c".repeat(64), jobId = "4567";
    process.env = { ...original, CI_COMMIT_SHA: commit, CI_JOB_ID: jobId,
      ATC_OWNED_SOURCE_TREE: tree, ATC_OWNED_PROBE_KEY: key };
    let returnedCommit = commit;
    const health: typeof fetch = async (_url, init) => {
      const challenge = new Headers(init?.headers).get("x-atc-isolation-challenge")!;
      return Response.json({ status: "ok", service: "main", commit: returnedCommit, commitSource: "owned-ci",
        attestation: { challenge, tree, jobId, signature: healthSignature(key, challenge, returnedCommit, tree, jobId) } });
    };
    try {
      await expect(requireLiveAppHealth("http://127.0.0.1:3000", health, true)).resolves.toEqual({ commit, source: "owned-ci" });
      returnedCommit = "d".repeat(40);
      await expect(requireLiveAppHealth("http://127.0.0.1:3000", health, true)).rejects.toThrow(/expected launch/);
    } finally { process.env = original; }
  });

  it("reads tenant B's own booking before probing tenant A resources", async () => {
    const tenant = (prefix: string): TenantFixture => ({
      tenantId: `${prefix}-tenant`,
      userId: `${prefix}-user`,
      sessionToken: `${prefix}-token`,
      knownIds: [`${prefix}-tenant`, `${prefix}-booking`],
      resourceIds: {
        booking: `${prefix}-booking`,
        conversation: `${prefix}-conversation`,
        contact: `${prefix}-contact`,
        group: `${prefix}-group`,
      },
    });
    const fixtures: CrossTenantFixtures = {
      tenantA: tenant("tenant-a"),
      tenantB: tenant("tenant-b"),
    };
    const route: RouteEntry = {
      method: "GET",
      path: "/api/bookings/[id]",
      hasParam: true,
      paramName: "id",
      filePath: "apps/main/src/app/api/bookings/[id]/route.ts",
    };
    const requests: Request[] = [];
    const failures = await probeTenantIsolationRoutes(
      "https://app.example.test",
      [route],
      fixtures,
      async (request) => {
        const resolved = request instanceof Request ? request : new Request(request);
        requests.push(resolved);
        if (requests.length === 1) {
          return Response.json({ booking: { id: fixtures.tenantB.resourceIds.booking } });
        }
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    );

    expect(failures).toEqual([]);
    expect(requests.map((request) => request.url)).toEqual([
      "https://app.example.test/api/bookings/tenant-b-booking",
      "https://app.example.test/api/bookings/tenant-a-booking",
    ]);
    expect(requests[0].headers.get("authorization")).toBe("Bearer tenant-b-token");
  });

  it("refuses to probe the owned runtime without a tenant host", () => {
    expect(() => probeFetchFor("", true)).toThrow(/CROSS_TENANT_TENANT_HOST_SUFFIX/);
    expect(probeFetchFor("", false)).toBe(fetch);
    expect(probeFetchFor("localhost", true)).not.toBe(fetch);
  });

  it("retries a dropped request once, and only after the runtime has answered again", async () => {
    const events: string[] = [];
    let drops = 1;
    const send: typeof fetch = async (input) => {
      const request = input as Request;
      events.push(`${request.method} ${await request.text()}`);
      if (drops-- > 0) throw new Error("read ECONNRESET");
      return Response.json({ ok: true });
    };
    const recovering = recoveringFetch(send, async () => { events.push("runtime back"); });
    const request = () => new Request("http://127.0.0.1:3000/api/x", { method: "POST", body: "{\"a\":1}" });

    expect((await recovering(request())).status).toBe(200);
    expect(events).toEqual(["POST {\"a\":1}", "runtime back", "POST {\"a\":1}"]);

    drops = 2;
    await expect(recovering(request())).rejects.toThrow(/ECONNRESET/);
    await expect(recoveringFetch(send, async () => { throw new Error("runtime did not return"); })(request()))
      .resolves.toBeInstanceOf(Response);
    drops = 1;
    await expect(recoveringFetch(send, async () => { throw new Error("runtime did not return"); })(request()))
      .rejects.toThrow(/did not return/);
  });

  it("sends the tenant's own Host to the runtime's address, which fetch() cannot do", async () => {
    const seen: { host?: string; authorization?: string; method?: string; url?: string; body: string }[] = [];
    const server = createServer((incoming, outgoing) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => {
        seen.push({ host: incoming.headers.host, authorization: incoming.headers.authorization, method: incoming.method, url: incoming.url, body: Buffer.concat(chunks).toString() });
        if (incoming.method === "DELETE") { outgoing.writeHead(204).end(); return; }
        outgoing.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ booking: { id: "tenant-b-booking" } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as { port: number };
      const base = `http://127.0.0.1:${port}`;
      const send = tenantHostFetch("cross-tenant-probe-b.localhost");
      await requireTenantOwnBookingRead(base, "tenant-b-booking", "tenant-b-token", send);
      const posted = await send(new Request(`${base}/api/x?y=1`, { method: "POST", body: "{\"a\":1}", headers: { Authorization: "Bearer t" } }));
      expect(posted.status).toBe(200);
      expect((await send(new Request(`${base}/api/x`, { method: "DELETE" }))).status).toBe(204);
      expect(seen.map((entry) => entry.host)).toEqual(Array(3).fill(`cross-tenant-probe-b.localhost:${port}`));
      expect(seen[0]).toMatchObject({ authorization: "Bearer tenant-b-token", method: "GET", url: "/api/bookings/tenant-b-booking" });
      expect(seen[1]).toMatchObject({ method: "POST", url: "/api/x?y=1", body: "{\"a\":1}" });
      // The control this replaces: the platform's fetch() silently keeps the address as Host.
      await fetch(new Request(`${base}/api/x`, { headers: { Host: "cross-tenant-probe-b.localhost" } }));
      expect(seen[3].host).toBe(`127.0.0.1:${port}`);
      await expect(send(new Request("https://127.0.0.1/api/x"))).rejects.toThrow(/plain-HTTP/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("fails loudly when tenant B's own-booking control is not exact readable evidence", async () => {
    const responses = [
      new Response("not found", { status: 404 }),
      new Response("server error", { status: 500 }),
      new Response("not json", { status: 200 }),
      new Response("not json", { status: 200, headers: { "content-type": "application/json" } }),
      Response.json({ booking: { id: "wrong-booking" } }),
      Response.json({ booking: {} }),
    ];
    for (const response of responses) {
      await expect(requireTenantOwnBookingRead(
        "https://app.example.test",
        "tenant-b-booking",
        "tenant-b-token",
        async () => response.clone(),
      )).rejects.toThrow(/own-booking positive control/i);
    }
    await expect(requireTenantOwnBookingRead(
      "https://app.example.test",
      "tenant-b-booking",
      "tenant-b-token",
      async () => { throw new Error("network down"); },
    )).rejects.toThrow(/own-booking positive control.*network down/i);
  });

  it("classifies live responses by known tenant-A evidence", async () => {
    const dynamicRoute: RouteEntry = {
      method: "GET",
      path: "/api/bookings/[id]",
      hasParam: true,
      paramName: "id",
      filePath: "apps/main/src/app/api/bookings/[id]/route.ts",
    };
    const staticRoute: RouteEntry = {
      ...dynamicRoute,
      path: "/api/bookings",
      hasParam: false,
      paramName: undefined,
    };
    const tenantAId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const tenantBId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const knownTenantAIdentifiers = new Set([tenantAId]);
    const json = (body: unknown, status = 200) => Response.json(body, { status });

    let requestedUrl = "";
    const dynamicLeak = await probeRoute(
      "https://app.example.test",
      dynamicRoute,
      tenantAId,
      "tenant-b-token",
      knownTenantAIdentifiers,
      async (request) => {
        requestedUrl = request instanceof Request ? request.url : request.toString();
        return json({ id: tenantBId });
      },
    );
    expect(requestedUrl).toBe(`https://app.example.test/api/bookings/${tenantAId}`);
    expect(dynamicLeak).toMatch(/known tenant-A resource/);

    await expect(probeRoute(
      "https://app.example.test",
      staticRoute,
      undefined,
      "tenant-b-token",
      knownTenantAIdentifiers,
      async () => json({ bookings: [{ id: tenantBId }] }),
    )).resolves.toBeUndefined();
    await expect(probeRoute(
      "https://app.example.test",
      staticRoute,
      undefined,
      "tenant-b-token",
      knownTenantAIdentifiers,
      async () => json({ bookings: [{ id: tenantAId }] }),
    )).resolves.toMatch(/known tenant-A identifier/);
    await expect(probeRoute(
      "https://app.example.test",
      staticRoute,
      undefined,
      "tenant-b-token",
      knownTenantAIdentifiers,
      async () => json({ href: `/api/bookings/${tenantAId}` }),
    )).resolves.toMatch(/known tenant-A identifier/);

    for (const deniedStatus of [401, 403, 404]) {
      await expect(probeFailure(
        dynamicRoute,
        new Response("denied", { status: deniedStatus }),
        true,
        knownTenantAIdentifiers,
      )).resolves.toBeUndefined();
    }
    await expect(probeFailure(
      staticRoute,
      new Response("server error", { status: 500 }),
      false,
      knownTenantAIdentifiers,
    )).resolves.toMatch(/SERVER ERROR/);
    await expect(probeFailure(
      staticRoute,
      new Response("not json", { status: 200 }),
      false,
      knownTenantAIdentifiers,
    )).resolves.toMatch(/UNVERIFIABLE 2XX/);
    await expect(probeFailure(
      staticRoute,
      new Response("not json", { status: 200, headers: { "content-type": "application/json" } }),
      false,
      knownTenantAIdentifiers,
    )).resolves.toMatch(/unreadable JSON/);
    await expect(probeRoute(
      "https://app.example.test",
      staticRoute,
      undefined,
      "tenant-b-token",
      knownTenantAIdentifiers,
      async () => { throw new Error("network down"); },
    )).resolves.toMatch(/network down/);
  });

  it("sends mutating methods a well-formed empty JSON object and other methods no body", async () => {
    const route = (method: RouteEntry["method"]): RouteEntry => ({
      method, path: "/api/tasks", hasParam: false, filePath: "apps/main/src/app/api/tasks/route.ts",
    });
    for (const method of ["POST", "PUT", "PATCH"] as const) {
      expect(await makeRequest(route(method), undefined, "t", "https://app.example.test").text()).toBe("{}");
    }
    for (const method of ["GET", "DELETE"] as const) {
      expect(makeRequest(route(method), undefined, "t", "https://app.example.test").body).toBeNull();
    }
  });

  it("holds an expected answer to its exact status, and never lets it excuse tenant-A data", async () => {
    const known = new Set(["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"]);
    const routes = enumerateRoutes(API_ROOT);
    for (const entry of expectedAnswers as ExpectedAnswer[]) {
      expect(EXPECTED_STATUSES, `${entry.method} ${entry.route}`).toContain(entry.status);
      expect(entry.reason.length, `${entry.method} ${entry.route}`).toBeGreaterThan(40);
      const route = routes.find((candidate) => candidate.method === entry.method && candidate.path === entry.route);
      expect(route, `${entry.method} ${entry.route} is not a route`).toBeDefined();
      expect(isAllowlisted(route!)).toBe(false);
      // No expectation may sit on a route the probe aims at a tenant-A resource.
      expect(matchingTenantResourceId(route!, { booking: "b", conversation: "c", contact: "k", group: "g" })).toBeUndefined();

      const answer = (status: number, body: string | null = null) => probeFailure(route!, new Response(body, { status }), false, known);
      await expect(answer(entry.status)).resolves.toBeUndefined();
      await expect(answer(entry.status === 204 ? 200 : 204)).resolves.toMatch(/STALE EXPECTATION/);
      await expect(answer(500, "x")).resolves.toMatch(/STALE EXPECTATION/);
      if (entry.status !== 204) {
        await expect(answer(entry.status, `{"id":"${[...known][0]}"}`)).resolves.toMatch(/known tenant-A identifier/);
      }
    }
    expect(expectedByRoute.size).toBe((expectedAnswers as ExpectedAnswer[]).length);
  });

  it("reports a tenant-A row that changed or was never seeded, whatever the responses said", async () => {
    const tenant = (prefix: string): TenantFixture => ({
      tenantId: `${prefix}-tenant`, userId: `${prefix}-user`, sessionToken: `${prefix}-token`, knownIds: [`${prefix}-tenant`],
      resourceIds: { booking: `${prefix}-booking`, conversation: `${prefix}-conversation`, contact: `${prefix}-contact`, group: `${prefix}-group` },
    });
    const fixtures: CrossTenantFixtures = { tenantA: tenant("tenant-a"), tenantB: tenant("tenant-b") };
    const ownBooking: typeof fetch = async () => Response.json({ booking: { id: "tenant-b-booking" } });
    const reads = (...snapshots: Record<string, unknown>[]) => async () => snapshots.shift()!;
    const forum = { id: "forum-a", tenant_id: "tenant-a-tenant" };

    await expect(probeTenantIsolationRoutes("https://app.example.test", [], fixtures, ownBooking,
      reads({ forums: forum, groups: { id: "g" } }, { forums: { ...forum }, groups: { id: "g" } }))).resolves.toEqual([]);
    await expect(probeTenantIsolationRoutes("https://app.example.test", [], fixtures, ownBooking,
      reads({ forums: forum, groups: { id: "g" } }, { forums: { ...forum, tenant_id: "tenant-b-tenant" }, groups: { id: "g" } })))
      .resolves.toEqual(["CROSS-TENANT WRITE: tenant A's seeded forums row changed while tenant B probed"]);
    await expect(probeTenantIsolationRoutes("https://app.example.test", [], fixtures, ownBooking,
      reads({ forums: forum }, { forums: null }))).resolves.toEqual([expect.stringMatching(/CROSS-TENANT WRITE.*forums/)]);
    await expect(probeTenantIsolationRoutes("https://app.example.test", [], fixtures, ownBooking,
      reads({ forums: null }, { forums: null }))).resolves.toEqual([expect.stringMatching(/FIXTURE MISSING.*forums/)]);
  });

  it("targets seeded IDs only on their matching route families", () => {
    const resourceIds = {
      booking: "tenant-a-booking",
      conversation: "tenant-a-conversation",
      contact: "tenant-a-contact",
      group: "tenant-a-group",
    };
    const route = (path: string): RouteEntry => ({
      method: "GET",
      path,
      hasParam: true,
      paramName: "id",
      filePath: `apps/main/src/app${path}/route.ts`,
    });
    expect(matchingTenantResourceId(route("/api/bookings/[id]"), resourceIds))
      .toBe(resourceIds.booking);
    expect(matchingTenantResourceId(route("/api/chat/conversations/[id]"), resourceIds))
      .toBe(resourceIds.conversation);
    expect(matchingTenantResourceId(route("/api/crm/contacts/[id]/timeline"), resourceIds))
      .toBe(resourceIds.contact);
    expect(matchingTenantResourceId(route("/api/groups/[id]/forum"), resourceIds))
      .toBe(resourceIds.group);
    expect(matchingTenantResourceId(route("/api/quotes/[id]"), resourceIds))
      .toBeUndefined();
  });

  it("exposes every seeded row ID for static response inspection", () => {
    const seed = {
      tenantId: "tenant-a",
      userPubId: "user-a",
      bookingId: "booking-a",
      convId: "conversation-a",
      contactId: "contact-a",
      groupId: "group-a",
      forumId: "forum-a",
    };
    expect(tenantFixtureEvidence(seed, "auth-user-a")).toEqual({
      knownIds: [
        "tenant-a",
        "user-a",
        "auth-user-a",
        "booking-a",
        "conversation-a",
        "contact-a",
        "group-a",
        "forum-a",
      ],
      resourceIds: {
        booking: "booking-a",
        conversation: "conversation-a",
        contact: "contact-a",
        group: "group-a",
      },
    });
  });
});

describe("Cross-tenant probe", () => {
  let routes: RouteEntry[] = [];

  beforeAll(() => {
    routes = enumerateRoutes(API_ROOT).filter((r) => !isAllowlisted(r));
  });

  if (!LIVE_PROBE_AVAILABLE) {
    if (process.env.ATC_OWNED_ISOLATION === "true") {
      it("requires all credentials for the owned live probe", () => {
        throw new Error("Owned cross-tenant coverage cannot skip missing live credentials.");
      });
      return;
    }
    it.skip("live cross-tenant requests skipped — APP_BASE_URL or fixture credentials unavailable; route enumeration completed", () => {});
    return;
  }

  // When fixtures are available, this block runs the real probe.
  // The fixture setup is imported lazily so the skip above short-circuits
  // cleanly when credentials are absent.
  it("tenant B cannot access tenant A resources on any route", async () => {
    const hosted = await requireLiveAppHealth(APP_BASE_URL, fetch, process.env.ATC_OWNED_ISOLATION === "true");
    console.info(sharedHostObservation(hosted));

    const { setupCrossTenantFixtures, tenantASeededRows } =
      await import("./fixtures/cross-tenant-setup");
    const fixtures = await setupCrossTenantFixtures(SUPABASE_URL, SERVICE_KEY);
    const owned = process.env.ATC_OWNED_ISOLATION === "true";
    const send = probeFetchFor(TENANT_HOST_SUFFIX, owned);
    const failures = await probeTenantIsolationRoutes(
      APP_BASE_URL,
      routes,
      fixtures,
      owned ? recoveringFetch(send, () => awaitOwnedRuntime(APP_BASE_URL)) : send,
      () => tenantASeededRows(SUPABASE_URL, SERVICE_KEY),
    );

    if (failures.length > 0) {
      throw new Error(
        `Cross-tenant probe failures:\n${failures.map((f) => `  - ${f}`).join("\n")}`,
      );
    }
  // The owned runtime serves `next dev`, which compiles each of the several hundred routes on its
  // first request; a deployed build answers within the default.
  }, process.env.ATC_OWNED_ISOLATION === "true" ? 20 * 60_000 : undefined);
});
