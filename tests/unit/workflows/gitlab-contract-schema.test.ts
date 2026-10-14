import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const roots: string[] = [];
function compare(before: unknown, after: unknown, malformedSide?: "before" | "after"): { status: number | null; report: string } {
  const temp = mkdtempSync(path.join(tmpdir(), "atc-contract-schema-"));
  roots.push(temp);
  for (const dir of ["before", "after"]) mkdirSync(path.join(temp, dir));
  writeFileSync(path.join(temp, "before", "response.json"), malformedSide === "before" ? "{ malformed" : JSON.stringify(before));
  writeFileSync(path.join(temp, "after", "response.json"), malformedSide === "after" ? "{ malformed" : JSON.stringify(after));
  const report = path.join(temp, "report.txt");
  const result = spawnSync(process.execPath, ["ci/gitlab/compare-contract-schemas.mjs", path.join(temp, "before"), path.join(temp, "after"), report], { encoding: "utf8" });
  return { status: result.status, report: readFileSync(report, "utf8") };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("actual GitLab contract schema comparator", () => {
  it.each(["before", "after"] as const)("retains an identifying failure artifact for malformed %s JSON", side => {
    const result = compare({ response: { body: { id: "old" } } }, { response: { body: { id: "new" } } }, side);
    expect(result.status).toBe(1);
    expect(result.report).toContain(`response.json: invalid fixture JSON in ${side === "before" ? "baseline" : "new recording"}`);
  });
  it("accepts fresh Stripe IDs, timestamps and Anthropic text with identical response shapes", () => {
    const result = compare(
      { request: { nonce: "old" }, response: { body: { id: "cus_old", created: 123, content: [{ text: "old answer", type: "text" }] } } },
      { request: { nonce: "new", newMetadata: true }, response: { body: { id: "cus_new", created: 987, content: [{ text: "new answer", type: "text" }] } } },
    );
    expect(result.status).toBe(0);
    expect(result.report).toBe("No schema drift detected.\n");
  });
  it.each([
    { id: 123, details: { active: true } },
    { id: "cus_new" },
    { id: "cus_new", details: { active: true, changed: true } },
  ])("fails on changed primitive types or removed/added response fields", body => {
    const result = compare({ response: { body: { id: "cus_old", details: { active: true } } } }, { response: { body } });
    expect(result.status).toBe(1);
    expect(result.report).toContain("response.json: schema changed");
  });
});
