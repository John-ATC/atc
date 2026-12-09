import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const resetSource = fs.readFileSync(path.join(root, "scripts/ci-reset-test-db.ts"), "utf8");
const deployWorkflow = fs.readFileSync(path.join(root, "ci/legacy-github-workflows/deploy.yml"), "utf8");
const nightlyWorkflow = fs.readFileSync(path.join(root, "ci/legacy-github-workflows/nightly-full-test.yml"), "utf8");
const vercelIgnore = fs.readFileSync(path.join(root, ".vercelignore"), "utf8");
const pnpmfile = fs.readFileSync(path.join(root, ".pnpmfile.mjs"), "utf8");

describe("RAG test database reset", () => {
  it("removes relocated extensions only for a RAG reset before rebuilding public", () => {
    const ragBranch = resetSource.match(/if \(target === "rag"\) \{([\s\S]*?)\n    \}/)?.[0] ?? "";

    expect(ragBranch).toContain("DROP EXTENSION IF EXISTS vector CASCADE;");
    expect(ragBranch).toContain("DROP EXTENSION IF EXISTS pg_trgm CASCADE;");
    expect(resetSource.match(/DROP EXTENSION IF EXISTS/g)).toHaveLength(2);
    expect(resetSource.replace(ragBranch, "")).not.toContain("DROP EXTENSION IF EXISTS");
    expect(resetSource.indexOf(ragBranch)).toBeLessThan(resetSource.indexOf("DROP SCHEMA IF EXISTS public CASCADE;"));
  });

  it("selects the RAG cleanup path at every RAG reset call site", () => {
    expect(deployWorkflow).toContain("pnpm db:reset:ci -- --target=rag");
    expect(nightlyWorkflow).toContain("pnpm db:reset:ci -- --target=rag");
  });
});

describe("atc-rag Vercel deployment root", () => {
  it("uses the Vercel project's configured apps/rag root exactly once", () => {
    const betaJob = deployWorkflow.slice(
      deployWorkflow.indexOf("\n  deploy-rag-beta:"),
      deployWorkflow.indexOf("\n  db-copy:"),
    );
    const productionStep = deployWorkflow.slice(
      deployWorkflow.indexOf("      - name: Vercel deploy (atc-rag production)"),
      deployWorkflow.indexOf("      - name: Smoke test atc-rag production"),
    );

    expect(betaJob).toContain('VERCEL_PROJECT_ID: ${{ secrets.VERCEL_RAG_PROJECT_ID }}');
    expect(betaJob).toContain("vercel deploy \\");
    expect(betaJob).toContain('--token="$VERCEL_TOKEN"');
    expect(betaJob).toContain("--yes");
    expect(betaJob).toContain('--build-env ENABLE_EXPERIMENTAL_COREPACK=1');
    expect(productionStep).toContain('VERCEL_PROJECT_ID: ${{ secrets.VERCEL_RAG_PROJECT_ID }}');
    expect(productionStep).toContain("vercel deploy \\");
    expect(productionStep).toContain("--prod");
    expect(productionStep).toContain("--yes");
    expect(productionStep).toContain('--token="$VERCEL_TOKEN"');
    expect(productionStep).toContain('--build-env ENABLE_EXPERIMENTAL_COREPACK=1');
    expect(betaJob).not.toContain("working-directory: apps/rag");
    expect(productionStep).not.toContain("working-directory: apps/rag");
  });

  it("uploads the pnpm lockfile hook and its imported runtime module", () => {
    expect(pnpmfile).toContain('from "./scripts/check-node-runtime.mjs"');
    expect(vercelIgnore).toContain("!/.pnpmfile.mjs");
    expect(vercelIgnore).toContain("/scripts/*");
    expect(vercelIgnore).toContain("!/scripts/check-node-runtime.mjs");
    expect(vercelIgnore).not.toMatch(/^\/scripts\/$/m);
  });

  it("uploads every module check-node-runtime.mjs imports, in the form Vercel's matcher honours", () => {
    // Without this re-include every hosted `pnpm install` fails: D-404 added the import
    // (2026-10-20) but nothing re-included it until !37. Vercel ignored the dir-only
    // `!/scripts/lib/` on a real deploy (!37), so the slash-less form is load-bearing.
    const runtimeCheck = fs.readFileSync(path.join(root, "scripts/check-node-runtime.mjs"), "utf8");
    const imports = [...runtimeCheck.matchAll(/from "\.\/(lib\/[^"]+)"/g)].map((m) => m[1]);
    expect(imports).toEqual(["lib/is-main-module.mjs"]);
    expect(vercelIgnore).toMatch(/^!\/scripts\/lib$/m);
    expect(vercelIgnore).not.toMatch(/^!\/scripts\/lib\/$/m);
    expect(vercelIgnore).toMatch(/^\/scripts\/lib\/\*$/m);
    for (const module of imports) expect(vercelIgnore).toMatch(new RegExp(`^!/scripts/${module.replaceAll(".", "\\.")}$`, "m"));
  });
});
