#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./lib/is-main-module.mjs";

const REQUIRED_ACTION_MAJORS = Object.freeze({
  "actions/cache": "v6",
  "actions/checkout": "v7",
  "actions/setup-node": "v7",
  "actions/upload-artifact": "v7",
  "dependabot/fetch-metadata": "v3",
  "gitleaks/gitleaks-action": "v3",
  "github/codeql-action/analyze": "v4",
  "github/codeql-action/init": "v4",
  "pnpm/action-setup": "v6",
});

const githubDirectory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../.github",
);
const workflowDirectory = join(githubDirectory, "workflows");
const actionsDirectory = join(githubDirectory, "actions");

function workflowFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return workflowFiles(path);
    return [".yml", ".yaml"].includes(extname(entry.name)) ? [path] : [];
  });
}

function compositeActionFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return compositeActionFiles(path);
    return ["action.yml", "action.yaml"].includes(entry.name) ? [path] : [];
  });
}

export function findActionRuntimeErrors(
  root = workflowDirectory,
  actionsRoot = actionsDirectory,
) {
  const actionPattern = Object.keys(REQUIRED_ACTION_MAJORS).join("|");
  const usesPattern = new RegExp(
    `^\\s*(?:-\\s+)?uses:\\s*(${actionPattern})@([^\\s#]+)`,
    "gm",
  );

  const files = [
    ...workflowFiles(root).map((file) => ({
      file,
      label: relative(root, file),
    })),
    ...compositeActionFiles(actionsRoot).map((file) => ({
      file,
      label: join("actions", relative(actionsRoot, file)),
    })),
  ];

  return files.flatMap(({ file, label }) => {
    const workflow = readFileSync(file, "utf8");
    const errors = [];
    for (const match of workflow.matchAll(usesPattern)) {
      const [, action, version] = match;
      const expectedVersion = REQUIRED_ACTION_MAJORS[action];
      if (version === expectedVersion) continue;

      const line = workflow.slice(0, match.index).split("\n").length;
      errors.push(
        `${label}:${line}: ${action}@${version} must use ${action}@${expectedVersion}.`,
      );
    }
    return errors;
  });
}

if (isMainModule(import.meta.url)) {
  const errors = findActionRuntimeErrors();
  if (errors.length > 0) {
    console.error(
      ["Workflow action runtime guard failed:", ...errors].join("\n"),
    );
    process.exitCode = 1;
  } else {
    console.log("Workflow action runtime guard passed.");
  }
}
