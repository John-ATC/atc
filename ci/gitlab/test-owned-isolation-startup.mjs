import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { images } from "./owned-isolation-config.mjs";

// Execute the launcher's own startup block and retry loop. Only the Docker transport and clock
// are substituted: no database, provider, service or application is started by these controls.
const source = readFileSync(new URL("owned-isolation.mjs", import.meta.url), "utf8");
function section(text, start, end) {
  assert.equal(text.split(start).length, 2, `Expected one production boundary: ${start}`);
  assert.equal(text.split(end).length, 2, `Expected one production boundary: ${end}`);
  const first = text.indexOf(start), last = text.indexOf(end);
  assert.ok(last > first);
  return text.slice(first, last);
}
const readiness = section(source, "async function ready(", "async function httpOk(");
const startup = section(source, '  stage = "managed-postgres";', '  stage = "real-auth-schema";');
const imageRoles = ["authenticator", "pgbouncer", "supabase_auth_admin", "supabase_storage_admin"];
const run = "atc-isolation-1234-startup-control";
const password = "startup-control-disposable";
let cases = 0;

async function scenario({ block = startup, tcpAt = 2, missingRole, failSql = false, failCreate = false, appExited = false } = {}) {
  const calls = [], assigned = [];
  let tick = 0;
  const env = {
    images, run, generated: { password }, stage: "",
    captureResources: () => {},
    resources: { children: appExited ? [{ exitCode: 1, signalCode: null }] : [] },
    evidence: { begin() {}, end(error) { return { exitCode: error?.status ?? null, signal: error?.signal ?? null }; } },
    async delay(ms) { assert.equal(ms, 1000); tick++; },
    service(name, image, memory, entries, args, extra) {
      calls.push("create");
      assert.equal(name, "db");
      assert.equal(image, images.postgres);
      assert.equal(memory, 768);
      assert.equal(entries.POSTGRES_PASSWORD, password);
      assert.equal(entries.POSTGRES_DB, "postgres");
      assert.equal(entries.PGDATABASE, "postgres");
      assert.equal(entries.PGPORT, "5432");
      assert.equal(entries.POSTGRES_PORT, "5432");
      assert.deepEqual(Array.from(args), ["postgres", "-c", "config_file=/etc/postgresql/postgresql.conf", "-c", "log_min_messages=fatal"]);
      assert.deepEqual(Array.from(extra), ["--publish", "15432:5432", "--mount", `type=volume,source=${run},target=/var/lib/postgresql/data`]);
      if (failCreate) throw new Error("controlled create failure");
      return `${run}-db`;
    },
    docker(args, options) {
      assert.equal(args[0], "exec");
      assert.ok(args.includes(`${run}-db`), "Every command must target the exact owned database.");
      if (args.includes("pg_isready")) {
        const host = args.indexOf("-h");
        const tcp = host !== -1 && args[host + 1] === "127.0.0.1";
        calls.push(tcp ? "tcp" : "socket");
        if (tcp) {
          assert.equal(args[args.indexOf("-p") + 1], "5432");
          if (tick < tcpAt) throw new Error("controlled TCP not ready");
        }
        // The official temporary server already accepts socket connections at tick zero.
        return "";
      }
      assert.ok(args.includes("psql"));
      assert.ok(args.includes("--no-psqlrc"));
      assert.equal(args[args.indexOf("-U") + 1], "supabase_admin");
      assert.equal(args[args.indexOf("-d") + 1], "postgres");
      calls.push("sql");
      if (failSql) throw new Error("controlled SQL failure");
      for (const statement of options.input.split("\n")) {
        const match = /^ALTER USER ([a-z_]+) WITH PASSWORD 'startup-control-disposable';$/.exec(statement);
        assert.ok(match, "Startup must only assign existing managed-role passwords.");
        const role = match[1];
        if (!imageRoles.includes(role) || role === missingRole) {
          if (args.includes("ON_ERROR_STOP=1")) throw new Error(`controlled absent managed role: ${role}`);
        } else assigned.push(role);
      }
      return "";
    },
  };
  try {
    await runInNewContext(`(async () => { ${readiness}\n${block}\n })()`, env, { timeout: 1000 });
    assert.ok(tick >= tcpAt, "Startup must not complete while only the initialization socket is ready.");
  } catch (error) {
    error.calls = calls;
    error.tick = tick;
    throw error;
  }
  cases++;
  return { calls, assigned, tick };
}
async function rejected(options, pattern, inspect = () => {}) {
  await assert.rejects(() => scenario(options), error => {
    assert.match(error.message, pattern);
    inspect(error);
    return true;
  });
  cases++;
}

for (const tcpAt of [0, 2, 89]) {
  const result = await scenario({ tcpAt });
  assert.equal(result.tick, tcpAt);
  assert.deepEqual(result.assigned, imageRoles);
  assert.equal(result.calls.at(-1), "sql");
  assert.equal(result.calls.filter(call => call === "tcp").length, tcpAt + 1);
  assert.ok(!result.calls.includes("socket"));
}
await rejected({ tcpAt: Infinity }, /Owned service readiness failed/, error => {
  assert.equal(error.code, "ETIMEDOUT");
  assert.equal(error.tick, 90, "Retain the existing readiness budget.");
  assert.ok(!error.calls.includes("sql"), "Unready servers must never receive initialization SQL.");
});
for (const missingRole of imageRoles) await rejected({ missingRole }, /absent managed role/);
await rejected({ failCreate: true }, /create failure/, error => assert.deepEqual(error.calls, ["create"]));
await rejected({ failSql: true }, /SQL failure/);
await rejected({ appExited: true }, /owned app exited/, error => assert.deepEqual(error.calls, ["create"]));

// These production-only reversions must fail the same observed image/entrypoint scenarios.
const socketOnly = startup.replace(', "-h", "127.0.0.1", "-p", "5432"', "");
assert.notEqual(socketOnly, startup);
await rejected({ block: socketOnly }, /only the initialization socket is ready/, error => {
  assert.equal(error.tick, 0);
  assert.ok(error.calls.includes("socket"));
});
const externalRole = startup.replace('"supabase_storage_admin"', '"supabase_functions_admin", "supabase_storage_admin"');
assert.notEqual(externalRole, startup);
await rejected({ block: externalRole }, /absent managed role: supabase_functions_admin/);
console.log(`OK: actual managed PostgreSQL startup passed ${cases} transport controls, including socket-only and external-role reversions; no live services used.`);
