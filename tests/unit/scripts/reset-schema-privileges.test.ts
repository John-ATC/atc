import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { psqlInvocation } from "../../../scripts/lib/psql-invocation";
import { resetRefusal } from "../../../ci/gitlab/reset-target-guard.mjs";

const root = path.resolve(import.meta.dirname, "../../..");
const ownerUrl = "postgresql://schema_owner:fixture-password@docker:15432/reset_fixture";
const producers = [
  { script: "ci-reset-test-db.ts", target: "main" },
  { script: "ci-reset-test-db.ts", target: "rag" },
  { script: "db-reset.ts", target: "main" },
];

async function executeProducer(source: string, script: string, target: string) {
  const statements: string[] = [];
  const connections: string[] = [];
  const migrations: { command: string; args: string[]; env: Record<string, string> }[] = [];
  let closed = false;
  const modules: Record<string, unknown> = {
    postgres: { default: (url: string) => {
      connections.push(url);
      return { unsafe: async (query: string) => { statements.push(query); }, end: async () => { closed = true; } };
    } },
    "node:child_process": { execFileSync: (command: string, args: string[], options: { env: Record<string, string> }) => {
      expect(closed).toBe(true);
      migrations.push({ command, args, env: options.env });
    } },
    "node:fs": { readdirSync: () => ["0002_second.sql", "ignore.txt", "0001_first.sql"] },
    "node:path": { join: path.join },
    "./lib/redact-secrets": { redactSecrets: () => "redacted" },
    "./lib/psql-invocation": { psqlInvocation },
    // The real guard (#685): the fixture URL is the job's own local database, the only kind it lets through unasked.
    "../ci/gitlab/reset-target-guard.mjs": { resetRefusal },
  };
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: false },
    fileName: script,
  }).outputText;
  const completion: unknown = runInNewContext(compiled, {
    exports: {},
    require: (name: string) => {
      if (!Object.hasOwn(modules, name)) throw new Error(`Unexpected reset dependency: ${name}`);
      return modules[name];
    },
    console: { log: () => {}, error: () => {} },
    process: {
      argv: ["node", script, `--target=${target}`], cwd: () => root,
      env: { RESET_TARGET_DB_URL: ownerUrl, CONFIRM_TEST_DB_RESET: "true", SUPABASE_DB_URL: ownerUrl, ALLOW_DB_RESET: "true" },
      exit: (code: number) => { throw new Error(`Reset exited unexpectedly: ${code}`); },
    },
  }, { filename: script, timeout: 1000 });
  expect(typeof completion).toBe("object");
  expect(completion).not.toBeNull();
  expect(typeof (completion as Promise<void>).then).toBe("function");
  await completion;
  expect(closed).toBe(true);
  expect(connections).toEqual([ownerUrl]);
  return { statements, migrations };
}

function assertPublicPrivileges(statements: string[]) {
  const resets = statements.filter(query => /CREATE SCHEMA public;/i.test(query));
  expect(resets).toHaveLength(1);
  const reset = resets[0];
  expect(reset).toMatch(/DROP SCHEMA IF EXISTS public CASCADE;\s*CREATE SCHEMA public;/i);
  const grants = statements.join("\n").match(/\b(?:GRANT|REVOKE)\b[^;]*;/gi)?.map(query => query.replace(/\s+/g, " ").toUpperCase());
  expect(grants).toEqual([
    "GRANT USAGE ON SCHEMA PUBLIC TO PUBLIC;",
    "REVOKE CREATE ON SCHEMA PUBLIC FROM PUBLIC;",
  ]);
  expect(reset).not.toMatch(/ALTER\s+(?:SCHEMA|ROLE)|GRANT[^;]*ON\s+DATABASE/i);
}

describe("reset schema privileges", () => {
  for (const { script, target } of producers) {
    const source = readFileSync(path.join(root, "scripts", script), "utf8");
    it(`${script} ${target} keeps owner DDL and PUBLIC USAGE without PUBLIC CREATE`, async () => {
      const { statements, migrations } = await executeProducer(source, script, target);
      assertPublicPrivileges(statements);
      if (script === "db-reset.ts") {
        expect(migrations).toHaveLength(2);
        expect(migrations.map(call => path.basename(call.args.at(-1)!))).toEqual(["0001_first.sql", "0002_second.sql"]);
        for (const call of migrations) {
          expect(call.command).toBe("psql");
          expect(call.args.slice(call.args.indexOf("-U"), call.args.indexOf("-U") + 2)).toEqual(["-U", "schema_owner"]);
          expect(call.env.PGPASSWORD).toBe("fixture-password");
        }
      } else {
        expect(migrations).toHaveLength(0);
        expect(statements.join("\n")).toContain("TRUNCATE supabase_migrations.schema_migrations");
        expect(statements.some(query => query.includes("DROP EXTENSION IF EXISTS vector"))).toBe(target === "rag");
      }
    });

    for (const [name, replacement] of [
      ["old PUBLIC CREATE grant", "GRANT CREATE ON SCHEMA public TO public;"],
      ["omitted default-ACL override", ""],
    ]) {
      it(`${script} ${target} rejects the ${name} production reversion`, async () => {
        const reverted = source.replace("REVOKE CREATE ON SCHEMA public FROM public;", replacement);
        expect(reverted).not.toBe(source);
        const { statements } = await executeProducer(reverted, script, target);
        expect(() => assertPublicPrivileges(statements)).toThrow();
      });
    }
  }
});
