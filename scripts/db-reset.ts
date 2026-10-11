import postgres from "postgres";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { redactSecrets } from "./lib/redact-secrets";
import { psqlInvocation } from "./lib/psql-invocation";

const dbUrl = process.env.SUPABASE_DB_URL;
const allowed = process.env.ALLOW_DB_RESET === "true";

if (!allowed) {
  console.error(
    "Refusing to run: db:reset is destructive (drops the public schema).\n" +
      "To proceed, set ALLOW_DB_RESET=true in your shell:\n" +
      "  ALLOW_DB_RESET=true pnpm db:reset\n" +
      "This guard prevents accidental data loss against shared environments.",
  );
  process.exit(1);
}

if (!dbUrl) {
  console.error("Error: SUPABASE_DB_URL must be set.");
  process.exit(1);
}

async function main(): Promise<void> {
  const sql = postgres(dbUrl!, { max: 1, idle_timeout: 10, onnotice: () => {} });

  try {
    console.log("Dropping public schema...");

    // The reset/migration owner keeps DDL; permissive default ACLs must not grant it to every role.
    await sql.unsafe(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'tenants'
        ) THEN
          SET LOCAL app.allow_tenant_hard_delete = 'true';
          PERFORM 1;
        END IF;
      END $$;

      DROP SCHEMA IF EXISTS public CASCADE;
      CREATE SCHEMA public;
      GRANT USAGE  ON SCHEMA public TO public;
      REVOKE CREATE ON SCHEMA public FROM public;
    `);

    console.log("Public schema dropped + recreated.");
  } finally {
    await sql.end();
  }

  const migrationsDir = join(process.cwd(), "apps/main/supabase/migrations");
  const migrations = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  console.log(`Reapplying ${migrations.length} migrations...`);
  for (const file of migrations) {
    // Host/user/db passed as discrete argv elements (never shell-interpolated),
    // password passed only via PGPASSWORD — psql's own `ps` output never shows
    // the credential, unlike a shell string that /bin/sh would expand into argv.
    const { args, env } = psqlInvocation(dbUrl!, join(migrationsDir, file));
    execFileSync("psql", args, { stdio: "inherit", env: { ...process.env, ...env } });
  }
}

main().catch((err) => {
  console.error("Reset failed:", redactSecrets(err));
  process.exit(1);
});
