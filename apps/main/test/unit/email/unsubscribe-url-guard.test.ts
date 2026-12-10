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

const SRC = join(process.cwd(), "apps/main/src");

// Files allowed to mention the raw path or sign tokens directly.
const HELPER = "lib/email/unsubscribe-url.ts";
const TOKEN_LIB = "lib/email/unsubscribe-token.ts";
// Files that still hold a hand-written unsubscribe URL. Each is a sample or
// preview with no recipient or tenant to sign for, tracked in #739; remove the
// entry when the file builds its link through the helper.
const ALLOWED_LEFTOVER = new Map<string, string>([
  ["lib/email/preview-vars.ts", "template-preview and send-preview use a fixed `token=preview` link (layoutFromRows has no recipient or tenant)"],
  ["app/api/admin/email-samples/route.ts", "admin sample sends use a static placeholder link to the marketing site"],
]);

function findViolations(relPath: string, text: string): string[] {
  if (relPath === HELPER) return [];
  const out: string[] = [];
  text.split("\n").forEach((line, i) => {
    const code = line.trim();
    if (code.startsWith("//") || code.startsWith("*") || code.startsWith("/*")) return;
    const where = `${relPath}:${i + 1}`;
    const allowed = ALLOWED_LEFTOVER.has(relPath);
    // Any prefix: /unsubscribe, /email/unsubscribe, /api/email/unsubscribe, ...
    // (`unsubscribe-confirmed` and `unsubscribe-token` do not match).
    if (/\/unsubscribe(?![-\w])/.test(code) && !allowed) {
      out.push(`${where} hand-builds an unsubscribe path: ${code}`);
    }
    if (/unsubscribe\?/.test(code) && !allowed) {
      out.push(`${where} hand-builds an unsubscribe query string: ${code}`);
    }
    if (/\bUNSUBSCRIBE_PATH\b/.test(code)) {
      out.push(`${where} uses the helper's path constant instead of buildUnsubscribeUrl: ${code}`);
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
  it("the route the helper's links point at exists", () => {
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
      'const u = "https://ai-travelconcierge.com/unsubscribe";',
      "const u = `${base}/app/unsubscribe`;",
      "const u = `${base}/api/email/unsubscribe`;",
      'import { UNSUBSCRIBE_PATH } from "@/lib/email/unsubscribe-url";',
      "const u = `${base}${UNSUBSCRIBE_PATH}?token=${t}`;",
    ];
    for (const line of bad) {
      expect(findViolations("inngest/new-sender.ts", line), line).not.toEqual([]);
    }
    expect(findViolations("inngest/new-sender.ts", "const ok = await buildUnsubscribeUrl({ baseUrl });")).toEqual([]);
    expect(findViolations("inngest/new-sender.ts", 'redirect("/email/unsubscribe-confirmed");')).toEqual([]);
  });

  it("the allow-list exempts only the path shapes, only for listed files", () => {
    const line = "const u = `${base}/email/unsubscribe?token=preview`;";
    for (const file of ALLOWED_LEFTOVER.keys()) {
      expect(findViolations(file, line), file).toEqual([]);
      expect(findViolations(file, "await signUnsubscribeToken({});"), file).not.toEqual([]);
    }
    expect(findViolations("lib/email/other.ts", line)).not.toEqual([]);
  });
});
