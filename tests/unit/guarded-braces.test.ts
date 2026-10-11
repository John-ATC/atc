import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dirname, "../..");
const require = createRequire(import.meta.url);

// Follow both real ESLint consumers, including the file override's installed
// resolution. Testing only the source directory would miss a stale lockfile.
function installedBraces(app: string): string {
  const appRequire = createRequire(resolve(root, "apps", app, "package.json"));
  const configRequire = createRequire(appRequire.resolve("eslint-config-next"));
  const pluginRequire = createRequire(configRequire.resolve("@next/eslint-plugin-next"));
  const globRequire = createRequire(pluginRequire.resolve("fast-glob"));
  const matchRequire = createRequire(globRequire.resolve("micromatch"));
  return matchRequire.resolve("braces");
}

function probe(entry: string, body: string) {
  return spawnSync(process.execPath, ["-e", `const braces = require(${JSON.stringify(entry)});\n${body}`], {
    cwd: root,
    encoding: "utf8",
    timeout: 2000,
    maxBuffer: 256 * 1024,
  });
}

function expectResourceRefusal(entry: string, body: string) {
  const result = probe(entry, `try { ${body}; process.exit(41); } catch (error) {
    if (error instanceof SyntaxError && error.code === 'ERR_BRACES_RESOURCE_LIMIT') process.exit(0);
    console.error(error); process.exit(42);
  }`);
  expect({ status: result.status, signal: result.signal, error: result.error?.message, stderr: result.stderr }).toEqual({
    status: 0, signal: null, error: undefined, stderr: "",
  });
}

const directAst = `let ast = { type: 'text', value: 'x' };
for (let i = 0; i < 500; i++) { const parent = { type: 'paren', nodes: [ast] }; ast.parent = parent; ast = parent; }
ast.type = 'root';`;

describe("guarded braces through the actual Next ESLint dependency", () => {
  for (const app of ["main", "rag"]) {
    it(`${app} resolves the truthful private fork, preserving upstream provenance`, () => {
      const entry = installedBraces(app);
      const metadata = JSON.parse(readFileSync(resolve(dirname(entry), "package.json"), "utf8"));
      const upstream = JSON.parse(readFileSync(resolve(dirname(entry), "UPSTREAM.json"), "utf8"));
      expect(metadata).toMatchObject({ name: "@atc/guarded-braces", version: "3.0.3-atc.1", private: true, license: "MIT" });
      expect(upstream).toMatchObject({ name: "braces", version: "3.0.3", source_commit: "74b2db2938fad48a2ea54a9c8bf27a37a62c350d" });
    });
  }

  for (const method of ["call", "array", "create", "parse", "compile", "expand", "stringify"]) {
    for (const [open, close] of [["{", "}"], ["(", ")"]]) {
      it(`${method} bounds nested ${open}${close} input before recursive walkers`, () => {
        const expression = method === "call" ? "braces(pattern, options)" : method === "array" ? "braces([pattern], options)" : `braces.${method}(pattern, options)`;
        expectResourceRefusal(installedBraces("main"), `const pattern = ${JSON.stringify(open)}.repeat(4900) + 'a,b' + ${JSON.stringify(close)}.repeat(4900);
          const options = { maxDepth: Infinity, depthLimit: false, maxLength: Infinity, maxNodes: Infinity };
          ${expression}`);
      });
    }
  }

  for (const method of ["compile", "expand", "stringify"]) {
    it(`${method} rejects a deep direct AST`, () => expectResourceRefusal(installedBraces("main"), `${directAst} braces.${method}(ast)`));
    it(`${method} rejects a child cycle without hanging`, () => expectResourceRefusal(installedBraces("main"), `const ast = { type: 'root', nodes: [] }; ast.nodes.push(ast); braces.${method}(ast)`));
    it(`${method} rejects a parent cycle without hanging`, () => expectResourceRefusal(installedBraces("main"), `const ast = { type: 'root', nodes: [] }; ast.parent = ast; braces.${method}(ast)`));
    it(`${method} bounds a wide direct AST`, () => expectResourceRefusal(installedBraces("main"), `const ast = { type: 'root', nodes: Array.from({length: 20003}, () => ({type: 'text', value: 'x'})) }; braces.${method}(ast)`));
    it(`direct lib/${method} cannot bypass the guard`, () => {
      const entry = resolve(dirname(installedBraces("main")), "lib", `${method}.js`);
      expectResourceRefusal(entry, `${directAst} braces(ast)`);
    });
  }

  for (const app of ["main", "rag"]) {
    it(`${app} rejects the actual Next root-directory glob exploit`, () => {
      const appRequire = createRequire(resolve(root, "apps", app, "package.json"));
      const configRequire = createRequire(appRequire.resolve("eslint-config-next"));
      const plugin = configRequire.resolve("@next/eslint-plugin-next");
      const entry = resolve(dirname(plugin), "utils/get-root-dirs.js");
      expectResourceRefusal(entry, `braces.getRootDirs({ cwd: process.cwd(), settings: { next: {
        rootDir: '{'.repeat(4900) + 'apps/main' + '}'.repeat(4900)
      } } })`);
    });
  }

  it("direct lib/parse bounds mixed parenthesis and brace nesting", () => {
    const entry = resolve(dirname(installedBraces("main")), "lib/parse.js");
    expectResourceRefusal(entry, `braces('({'.repeat(100) + 'x' + '})'.repeat(100))`);
  });

  it("preserves normal API behavior, escaping, ranges, options, and the boundary", () => {
    const braces = require(installedBraces("main"));
    const cases = ["a/{b,c}/d", "file-{01..05..2}", "x{a,{b,c}}z", "escaped\\{a,b\\}", "{a,a,,b}", "a{c..a}"];
    for (const pattern of cases) {
      expect(braces(pattern)).toEqual([braces.compile(pattern)]);
      expect(braces.stringify(braces.parse(pattern))).toEqual(braces.stringify(pattern));
      expect(braces.expand(pattern)).toEqual(braces(pattern, { expand: true }));
    }
    expect(braces.expand("file-{01..05..2}")).toEqual(["file-01", "file-03", "file-05"]);
    expect(braces(["{a,a,,b}"], { expand: true, nodupes: true, noempty: true })).toEqual(["a", "b"]);
    expect(braces.compile("{".repeat(100) + "a,b" + "}".repeat(100))).toBeTypeOf("string");
    expect(braces.parse("(".repeat(100) + "x" + ")".repeat(100))).toHaveProperty("type", "root");
    expect(braces.parse('"' + "{".repeat(500) + '"')).toHaveProperty("type", "root");
    expect(braces.compile("\\{".repeat(500))).toBeTypeOf("string");
  });
});
