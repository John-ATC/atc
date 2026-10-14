#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const [baseDir, currentDir, reportPath] = process.argv.slice(2);
if (!baseDir || !currentDir || !reportPath || process.argv.length !== 5) {
  throw new Error("usage: compare-contract-schemas.mjs BASE_DIR CURRENT_DIR REPORT_PATH");
}
function keys(value, prefix = "") {
  if (typeof value !== "object" || value === null) return [`${prefix}:${typeof value}`];
  return Object.entries(value).flatMap(([key, child]) => keys(child, prefix ? `${prefix}.${key}` : key));
}
const files = new Set([baseDir, currentDir].flatMap(dir => readdirSync(dir, { recursive: true }).filter(file => file.endsWith(".json"))));
const differences = [];
for (const file of [...files].sort()) {
  const paths = [path.join(baseDir, file), path.join(currentDir, file)];
  if (paths.some(filePath => !existsSync(filePath))) {
    differences.push(`${file}: ${existsSync(paths[0]) ? "MISSING in new recording" : "ADDED in new recording"}`);
    continue;
  }
  const [before, after] = paths.map(filePath => {
    let fixture;
    try { fixture = JSON.parse(readFileSync(filePath, "utf8")); }
    catch {
      differences.push(`${file}: invalid fixture JSON in ${filePath === paths[0] ? "baseline" : "new recording"}`);
      return null;
    }
    return new Set(keys(fixture.response?.body));
  });
  if (!before || !after) continue;
  const removed = [...before].filter(key => !after.has(key)).sort();
  const added = [...after].filter(key => !before.has(key)).sort();
  if (removed.length || added.length) {
    differences.push(`${file}: schema changed`);
    if (removed.length) differences.push(`  removed: ${removed.join(", ")}`);
    if (added.length) differences.push(`  added: ${added.join(", ")}`);
  }
}
writeFileSync(reportPath, differences.length ? `${differences.join("\n")}\n` : "No schema drift detected.\n");
console.log(differences.length ? `SCHEMA DRIFT DETECTED:\n${differences.join("\n")}` : "No schema drift detected.");
if (differences.length) process.exit(1);
