// Decides which jobs a pull request needs, from the same allowlists the GitLab pipeline uses
// (`changes:` in .gitlab-ci.yml), so the two hosts cannot disagree about what counts as code.
// Usage: node ci/github/classify.mjs <base-sha> <head-sha>   (pull requests)
//        node ci/github/classify.mjs --all                   (every other event)
// Writes code/unit/memory/deps = true|false to GITHUB_OUTPUT. Any doubt answers "true": a job
// that runs needlessly costs minutes, a job that is skipped wrongly goes green on untested code.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const emit = (flags) => {
  const text = Object.entries(flags).map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
  process.stdout.write(text);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, text);
};

// GitLab matches with File.fnmatch?(glob, path, FNM_PATHNAME|FNM_DOTMATCH|FNM_EXTGLOB). Same
// model as ci/gitlab/test-docs-only-classification.mjs, which asserts the allowlist is complete.
// FNM_EXTGLOB also gives `{a,b}` and `[abc]` a meaning. No allowlist uses them today and this
// model does not implement them, so one that appears must stop the classifier rather than be
// matched as literal text, which would match nothing and skip the heavy jobs.
const toRegExp = (glob) => {
  if (/[{}[\]]/.test(glob)) throw new Error(`Unsupported glob syntax: ${glob}`);
  return new RegExp(
    "^" +
      glob
        .split(/(\*\*\/|\*\*|\*|\?|\.)/)
        .map((part) =>
          part === "**/" ? "(?:[^/]+/)*"
          : part === "**" ? ".*"
          : part === "*" ? "[^/]*"
          : part === "?" ? "[^/]"
          : part === "." ? "\\."
          : part.replace(/[\\^$+(){}\[\]|]/g, "\\$&"),
        )
        .join("") +
      "$",
  );
};
// Every list item in a rule block is a rule keyword or a glob. An item that is neither (single
// quotes, a trailing comment) is an error, never a glob silently left out.
const globs = (text) =>
  [...text.matchAll(/^\s+- (.*)$/gm)]
    .map((m) => m[1])
    .filter((item) => !/^(if|when|changes|exists):/.test(item))
    .map((item) => {
      const glob = item.match(/^"([^"]+)"$/) ?? item.match(/^([^\s"'#]+)$/);
      if (!glob) throw new Error(`Unparsed allowlist item: ${item}`);
      return glob[1];
    });

export function classify(ci, paths) {
  const block = ci.slice(ci.indexOf(".code_change_rules:"));
  const first = block.indexOf("    - if:");
  const code = globs(block.slice(first, block.indexOf("    - if:", first + 1)));
  const unitStart = ci.indexOf("\nunit_tests:\n");
  const unitBlock = ci.slice(unitStart + 1, ci.indexOf("\n\n", unitStart + 1));
  const unitRules = [...unitBlock.matchAll(/^ {4}- if:/gm)].map((m) => m.index);
  const agent = globs(unitBlock.slice(unitRules[0], unitRules[1]));
  const memoryStart = ci.indexOf("\nmemory_guard:\n");
  const memory = globs(ci.slice(memoryStart, ci.indexOf("    - when: never", memoryStart)));
  const depsStart = ci.indexOf("\ndependency_review:\n");
  const deps = globs(ci.slice(ci.indexOf("changes:", depsStart), ci.indexOf("    - when: never", depsStart)));
  for (const [name, list, min] of [["code", code, 20], ["agent", agent, 3], ["memory", memory, 5], ["deps", deps, 5]]) {
    if (list.length < min) throw new Error(`Expected the ${name} allowlist, found ${list.length} globs.`);
  }
  const any = (globs) => { const res = globs.map(toRegExp); return paths.some((p) => res.some((re) => re.test(p))); };
  // An empty diff means the classifier saw nothing, not that nothing changed.
  if (!paths.length) throw new Error("Empty diff.");
  const isCode = any(code);
  return { code: isCode, unit: isCode || any(agent), memory: any(memory), deps: any(deps) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args[0] === "--all") {
    // GitLab runs the heavy jobs unfiltered off merge requests; the two merge-request-only
    // guards do not exist there.
    emit({ code: true, unit: true, memory: false, deps: false });
  } else {
    try {
      const [base, head] = args;
      if (!/^[0-9a-f]{40}$/.test(base ?? "") || !/^[0-9a-f]{40}$/.test(head ?? "")) throw new Error("Need full base and head SHAs.");
      const paths = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", `${base}...${head}`], { encoding: "utf8" }).split("\0").filter(Boolean);
      emit(classify(readFileSync(".gitlab-ci.yml", "utf8"), paths));
    } catch (error) {
      console.error(`WARNING: classification failed (${error.message}); running every job.`);
      emit({ code: true, unit: true, memory: true, deps: true });
    }
  }
}
