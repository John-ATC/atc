#!/usr/bin/env node

import { isMainModule } from "./lib/is-main-module.mjs";

const REQUIRED_NODE_MAJOR = 24;

export function getNodeRuntimeError(version, execPath) {
  if (new RegExp(`^v?${REQUIRED_NODE_MAJOR}\\.\\d+\\.\\d+$`).test(version)) return null;

  return [
    `Node.js ${REQUIRED_NODE_MAJOR}.x is required; found ${version}.`,
    `Runtime: ${execPath}`,
    "Run `nvm use` from the repository root and retry.",
  ].join("\n");
}

if (isMainModule(import.meta.url)) {
  const error = getNodeRuntimeError(process.version, process.execPath);
  if (error) {
    console.error(error);
    process.exitCode = 1;
  } else {
    console.log(`Node.js ${process.versions.node} satisfies the required 24.x runtime.`);
  }
}
