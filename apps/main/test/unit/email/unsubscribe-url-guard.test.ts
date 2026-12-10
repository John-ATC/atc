// #719 — guard: every unsubscribe link built in apps/main/src goes through
// buildUnsubscribeUrl (lib/email/unsubscribe-url.ts).
//
// Before this, eight senders hand-built links: five at /email/unsubscribe (no
// handler there), two with fixed-word tokens, one with ?u=, one with
// ?email=&category= (the handler reads only ?token=). A new hand-built link
// fails here instead of shipping a dead unsubscribe button.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { UNSUBSCRIBE_PATH } from "@/lib/email/unsubscribe-url";

const SRC = join(process.cwd(), "apps/main/src");

// Files allowed to mention the raw path or sign tokens directly.
const HELPER = "lib/email/unsubscribe-url.ts";
const TOKEN_LIB = "lib/email/unsubscribe-token.ts";
// Known leftover, tracked as a follow-up on #719: the template-preview routes
// (and send-preview, which really sends) use a fixed-word `token=preview` link
// because layoutFromRows() has no recipient or tenant to sign for. Remove this
// entry when preview-vars builds its link through the helper.
const ALLOWED_LEFTOVER = new Set(["lib/email/preview-vars.ts"]);

function findViolations(relPath: string, text: string): string[] {
  if (relPath === HELPER) return [];
  const out: string[] = [];
  text.split("\n").forEach((line, i) => {
    const code = line.trim();
    if (code.startsWith("//") || code.startsWith("*") || code.startsWith("/*")) return;
    const where = `${relPath}:${i + 1}`;
    if (/\/email\/unsubscribe(?![-\w])/.test(code) && !ALLOWED_LEFTOVER.has(relPath)) {
      out.push(`${where} hand-builds an unsubscribe path: ${code}`);
    }
    if (/unsubscribe\?/.test(code) && !ALLOWED_LEFTOVER.has(relPath)) {
      out.push(`${where} hand-builds an unsubscribe query string: ${code}`);
    }
    if (/\bsignUnsubscribeToken\s*\(/.test(code) && relPath !== TOKEN_LIB) {
      out.push(`${where} signs an unsubscribe token outside the helper: ${code}`);
    }
  });
  return out;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

describe("unsubscribe link construction (#719)", () => {
  it("the helper's path is the route the app actually has", () => {
    expect(UNSUBSCRIBE_PATH).toBe("/api/email/unsubscribe");
    expect(existsSync(join(SRC, "app/api/email/unsubscribe/route.ts"))).toBe(true);
  });

  it("no source file builds an unsubscribe URL outside the shared helper", () => {
    const violations = sourceFiles(SRC).flatMap((file) =>
      findViolations(relative(SRC, file), readFileSync(file, "utf8")),
    );
    expect(violations).toEqual([]);
  });

  it("the detector catches each shape that used to ship", () => {
    const bad = [
      "const u = `${base}/email/unsubscribe?token=${t}`;",
      "const u = `${base}/email/unsubscribe?token=task-reminder`;",
      "const u = `${base}/email/unsubscribe?u=${admin.id}`;",
      "const u = `${base}/api/email/unsubscribe?email=${e}&category=marketing`;",
      "const t = await signUnsubscribeToken({ email, tenant_id, category });",
    ];
    for (const line of bad) {
      expect(findViolations("inngest/new-sender.ts", line), line).not.toEqual([]);
    }
    expect(findViolations("inngest/new-sender.ts", "const ok = await buildUnsubscribeUrl({ baseUrl });")).toEqual([]);
  });
});
