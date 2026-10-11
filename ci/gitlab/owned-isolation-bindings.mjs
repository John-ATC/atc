import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { assertBindings } from "./owned-isolation-config.mjs";
import { checkedSource, readPrivateReceipt } from "./owned-isolation-provenance.mjs";

const moduleUrl = pathToFileURL(realpathSync(fileURLToPath(import.meta.url)));

export function checkOwnedConsumer() {
  const receipt = readPrivateReceipt(process.env.ATC_OWNED_RUNTIME_RECEIPT ?? "");
  if (receipt.schema !== 1 || receipt.root !== path.resolve(path.dirname(fileURLToPath(moduleUrl)), "../..")) {
    throw new Error("Owned receipt identifies another checkout.");
  }
  checkedSource(receipt.root, process.env.CI_COMMIT_SHA);
  assertBindings(process.env, receipt);
  return receipt;
}

if (process.argv[1] && existsSync(process.argv[1]) && moduleUrl.href === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3 || !["--assert", "--reload"].includes(process.argv[2])) throw new Error("Invalid owned consumer operation.");
    checkOwnedConsumer();
    if (process.argv[2] === "--reload") {
      for (const key of ["SUPABASE_TEST_DB_URL", "SUPABASE_RAG_TEST_DB_URL"]) {
        const url = new URL(process.env[key]);
        execFileSync("psql", ["--no-psqlrc", "--set", "ON_ERROR_STOP=1", "--command", "NOTIFY pgrst, 'reload schema';"], {
          env: { PATH: process.env.PATH, PGHOST: url.hostname, PGPORT: url.port, PGUSER: url.username,
            PGPASSWORD: url.password, PGDATABASE: url.pathname.slice(1), PGCONNECT_TIMEOUT: "10" },
          stdio: ["ignore", "ignore", "pipe"], timeout: 20_000,
        });
      }
    }
  } catch {
    console.error("ERROR: owned isolation binding or schema reload failed.");
    process.exitCode = 1;
  }
}
