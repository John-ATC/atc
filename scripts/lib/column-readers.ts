// Pure logic for the column-reader CI gate.
//
// Companion to dropped-column-readers.ts. That module catches columns that
// were DROPPED by a migration; this one catches columns that were NEVER on
// the table — the class that caused #1183 (tenants.tier, which doesn't
// exist; tenant tier is stored as tier_id FK).
//
// Approach: parse every migration in filename order to build the live column
// set for each table (CREATE TABLE column lists + ALTER TABLE ADD/DROP/RENAME
// ops). Then scan source files for `.select("col, ...")` strings anchored to
// `.from("<table>")` calls and flag column names absent from the live set.
//
// The same window is also scanned for PostgREST filter/ordering methods
// (`.eq/.lt/.order/...("col", ...)`): a nonexistent column there raises 42703
// at runtime exactly like one in a select list (#610, rag_retrieval_log
// `.lt("created_at")`). Only the FIRST argument, as a plain string literal, is
// checked; `.or("...")`, `.match({...})`, raw SQL and `.rpc()` args are not.
//
// Known limits (documented, not hidden):
//   - `.select("*")` is skipped — wildcard readers are not checkable here.
//   - Embedded resources (`.select("rel(col)")`) are skipped — they reference
//     a related table's columns, not the base table's.
//   - JSON operators (`col->key`) and modifiers (`!inner`) are skipped.
//   - Views, temp tables, and tables from schemas other than public are not
//     parsed from migrations — queries against them skip the check (no false
//     positives, but also no coverage).

import type { Migration, SourceFile, Violation } from "./dropped-column-readers";

export type { Migration, SourceFile, Violation };

function normalize(sql: string): string {
  return sql
    .replace(/--[^\n]*\n/g, "\n")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\s+/g, " ");
}

// Split a string on `sep` character at depth 0 (ignores occurrences inside parens).
function splitAtDepthZero(s: string, sep: string): string[] {
  const result: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")") depth--;
    else if (s[i] === sep && depth === 0) {
      result.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  result.push(s.slice(start).trim());
  return result.filter(Boolean);
}

const CONSTRAINT_KW = /^(CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN|LIKE|INHERITS|INDEX|EXCLUDE)\b/i;

// Build the complete live-column set for every table across all migrations,
// processing them in filename (chronological) order.
export function computeLiveColumns(migrations: Migration[]): Map<string, Set<string>> {
  const live = new Map<string, Set<string>>();

  for (const m of migrations) {
    const norm = normalize(m.content);

    // 1. CREATE TABLE — seed the column set for the table.
    const createRe =
      /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-z_][a-z0-9_]*)\s*\(/gi;
    let cm: RegExpExecArray | null;
    while ((cm = createRe.exec(norm)) !== null) {
      const table = cm[1].toLowerCase();
      const bodyStart = cm.index + cm[0].length;
      let depth = 1;
      let i = bodyStart;
      while (i < norm.length && depth > 0) {
        if (norm[i] === "(") depth++;
        else if (norm[i] === ")") depth--;
        i++;
      }
      const body = norm.slice(bodyStart, i - 1);
      const items = splitAtDepthZero(body, ",");
      if (!live.has(table)) live.set(table, new Set());
      const cols = live.get(table)!;
      for (const item of items) {
        if (CONSTRAINT_KW.test(item.trimStart())) continue;
        const tok = /^([a-z_][a-z0-9_]*)/i.exec(item.trimStart());
        if (tok) cols.add(tok[1].toLowerCase());
      }
    }

    // 2. ALTER TABLE — apply ADD/DROP/RENAME ops in statement order.
    for (const stmt of norm.split(";")) {
      const alter =
        /\bALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/i.exec(
          stmt,
        );
      if (!alter) continue;
      const table = alter[1].toLowerCase();

      const dropRe = /\bDROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?([a-z_][a-z0-9_]*)/gi;
      let d: RegExpExecArray | null;
      while ((d = dropRe.exec(stmt)) !== null) {
        live.get(table)?.delete(d[1].toLowerCase());
      }

      const addRe = /\bADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)/gi;
      let a: RegExpExecArray | null;
      while ((a = addRe.exec(stmt)) !== null) {
        if (!live.has(table)) live.set(table, new Set());
        live.get(table)!.add(a[1].toLowerCase());
      }

      const renameRe =
        /\bRENAME\s+COLUMN\s+([a-z_][a-z0-9_]*)\s+TO\s+([a-z_][a-z0-9_]*)/gi;
      let r: RegExpExecArray | null;
      while ((r = renameRe.exec(stmt)) !== null) {
        live.get(table)?.delete(r[1].toLowerCase());
        if (!live.has(table)) live.set(table, new Set());
        live.get(table)!.add(r[2].toLowerCase());
      }
    }
  }

  return live;
}

// Parse a Supabase `.select()` argument into bare column names, skipping
// wildcards, embedded resources (have parens), JSON operators, and modifiers.
export function parseSelectColumns(selectArg: string): string[] {
  const cols: string[] = [];
  for (const raw of splitAtDepthZero(selectArg, ",")) {
    const t = raw.trim();
    if (!t || t === "*") continue;
    if (t.startsWith("!")) continue; // e.g. !inner, !left
    if (t.includes("(")) continue; // embedded resource or aggregate
    if (t.includes("->")) continue; // JSON operator
    // PostgREST alias syntax: alias:real_column — take the part AFTER the colon.
    const base = t.includes(":") ? t.slice(t.indexOf(":") + 1).trim() : t;
    const ident = /^([a-z_][a-z0-9_]*)/i.exec(base);
    if (ident) cols.push(ident[1].toLowerCase());
  }
  return cols;
}

// Regex anchors: `.from("table")` and `.select("col, ...")`.
// The select regex intentionally stops at the first quote char so it handles
// both double-quoted and single-quoted strings without overfitting.
const FROM_RE = /\.from\(\s*["'](?:public\.)?([a-z_][a-z0-9_]*)["']\s*\)/gi;
// Matches .select( followed by a quoted string (first arg only).
const SELECT_RE = /\.select\(\s*["']([^"']*)["']/g;

// First argument of a PostgREST filter/ordering method, as a plain identifier
// literal. Dotted ("rel.col") and JSON-path ("col->k") forms don't match.
const FILTER_RE =
  /\.(?:eq|neq|gt|gte|lt|lte|like|ilike|likeAllOf|likeAnyOf|ilikeAllOf|ilikeAnyOf|is|isDistinct|in|notIn|not|contains|containedBy|overlaps|order|filter|textSearch|regexMatch|regexIMatch|rangeGt|rangeGte|rangeLt|rangeLte|rangeAdjacent)\(\s*["']([a-z_][a-z0-9_]*)["']/gi;

// Blank out comments (keeping offsets and newlines) so prose that mentions
// `.lt("col", …)` isn't read as a filter. String-aware: `//` or `/*` inside a
// '...', "..." or `...` literal is text, not a comment, so it can't hide a
// real filter that follows it. The window always starts at a `.from(` call, so
// the scan begins in code state. Regex literals aren't tracked (documented limit).
function blankComments(text: string): string {
  const out = text.split("");
  const blankRange = (from: number, to: number): void => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  // One entry per open template `${`: the count of unclosed `{` inside it.
  const interpolations: number[] = [];

  // From just after a backtick or a closing `}`: skip template text to the
  // closing backtick, or to the next `${` (code state resumes inside it).
  const skipTemplate = (start: number): number => {
    let i = start;
    while (i < text.length) {
      if (text[i] === "\\") i += 2;
      else if (text[i] === "`") return i + 1;
      else if (text[i] === "$" && text[i + 1] === "{") {
        interpolations.push(0);
        return i + 2;
      } else i++;
    }
    return i;
  };

  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (c === "/" && n === "/") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? text.length : end;
      blankRange(i, stop);
      i = stop;
    } else if (c === "/" && n === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      blankRange(i, stop);
      i = stop;
    } else if (c === '"' || c === "'") {
      // Quoted strings end at the closing quote or the line end (unterminated).
      i++;
      while (i < text.length && text[i] !== c && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
      i++;
    } else if (c === "`") {
      i = skipTemplate(i + 1);
    } else if (c === "{" && interpolations.length > 0) {
      interpolations[interpolations.length - 1]++;
      i++;
    } else if (c === "}" && interpolations.length > 0) {
      if (interpolations[interpolations.length - 1] === 0) {
        interpolations.pop();
        i = skipTemplate(i + 1);
      } else {
        interpolations[interpolations.length - 1]--;
        i++;
      }
    } else {
      i++;
    }
  }
  return out.join("");
}

const WINDOW_CHARS = 800;

export function findSelectViolations(
  live: Map<string, Set<string>>,
  sources: SourceFile[],
): Violation[] {
  const violations: Violation[] = [];

  for (const src of sources) {
    const content = src.content;

    // Collect all .from("table") positions in this file.
    const froms: Array<{ table: string; index: number }> = [];
    FROM_RE.lastIndex = 0;
    let fm: RegExpExecArray | null;
    while ((fm = FROM_RE.exec(content)) !== null) {
      froms.push({ table: fm[1].toLowerCase(), index: fm.index });
    }

    for (let i = 0; i < froms.length; i++) {
      const { table, index } = froms[i];
      const liveCols = live.get(table);
      // Skip unknown tables (views, temp tables, non-public schema) — no false positives.
      if (!liveCols || liveCols.size === 0) continue;

      const hardCap = index + WINDOW_CHARS;
      const nextFrom = i + 1 < froms.length ? froms[i + 1].index : content.length;
      const windowEnd = Math.min(nextFrom, hardCap, content.length);
      const windowText = blankComments(content.slice(index, windowEnd));

      const report = (col: string, offset: number): void => {
        if (liveCols.has(col)) return;
        const absoluteIdx = index + offset;
        const line = content.slice(0, absoluteIdx).split("\n").length;
        const lineStart = content.lastIndexOf("\n", absoluteIdx) + 1;
        let lineEnd = content.indexOf("\n", absoluteIdx);
        if (lineEnd < 0) lineEnd = content.length;
        violations.push({
          file: src.file,
          line,
          table,
          column: col,
          snippet: content.slice(lineStart, lineEnd).trim(),
        });
      };

      SELECT_RE.lastIndex = 0;
      let sm: RegExpExecArray | null;
      while ((sm = SELECT_RE.exec(windowText)) !== null) {
        for (const col of parseSelectColumns(sm[1])) report(col, sm.index);
      }

      FILTER_RE.lastIndex = 0;
      let flm: RegExpExecArray | null;
      while ((flm = FILTER_RE.exec(windowText)) !== null) {
        report(flm[1].toLowerCase(), flm.index);
      }
    }
  }

  return violations;
}

// Exceptions file format: `table.column # reason` (reason required).
// Mirrors dropped-column-readers.ts parseExceptions exactly.
export function parseExceptions(text: string): Set<string> {
  const set = new Set<string>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const hashIdx = line.indexOf("#");
    if (hashIdx < 0) continue;
    const name = line.slice(0, hashIdx).trim();
    const reason = line.slice(hashIdx + 1).trim();
    if (name && reason) set.add(name.toLowerCase());
  }
  return set;
}

// An exception entry that no current violation matches is stale: it can only
// mask a future bug with the same `table.column`. Returned sorted for stable output.
export function findUnusedExceptions(
  exceptions: ReadonlySet<string>,
  violations: ReadonlyArray<{ table: string; column: string }>,
): string[] {
  const hit = new Set(violations.map((v) => `${v.table}.${v.column}`.toLowerCase()));
  return [...exceptions].filter((e) => !hit.has(e)).sort((a, b) => a.localeCompare(b));
}
