// The static-column reader gate exists because tsc cannot catch references to
// columns that NEVER EXISTED on a table — Supabase JS column names are plain
// strings. Issue #1183 (tenants.tier, a FK that was always tier_id) is the
// canonical incident: the personas PATCH route read .tier while the schema had
// only .tier_id, and nothing caught it until runtime.
//
// These tests pin the gate behavior in BOTH directions:
//   - Real violations MUST be flagged (the #1183 failure shape)
//   - Legitimate look-alikes MUST NOT trigger false positives:
//       views / unknown tables, wildcard selects, embedded resources,
//       JSON operators, next-table windows, exceptions file silencing

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it, expect } from "vitest";
import {
  computeLiveColumns,
  parseSelectColumns,
  findSelectViolations,
  parseExceptions,
  findUnusedExceptions,
  type Migration,
  type SourceFile,
} from "../../../scripts/lib/column-readers";

const mig = (content: string, file = "001.sql"): Migration => ({ file, content });
const src = (content: string, file = "reader.ts"): SourceFile => ({ file, content });

// ─── computeLiveColumns ────────────────────────────────────────────────────

describe("computeLiveColumns", () => {
  it("seeds columns from CREATE TABLE — skips CONSTRAINT/PRIMARY/UNIQUE/CHECK/FOREIGN keywords", () => {
    const live = computeLiveColumns([
      mig(`CREATE TABLE public.tenants (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        legal_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'onboarding',
        tier_id UUID REFERENCES public.tier_definitions(id),
        CONSTRAINT tenants_status_check CHECK (status IN ('onboarding','active')),
        UNIQUE (legal_name)
      );`),
    ]);
    const cols = live.get("tenants")!;
    expect(cols).toContain("id");
    expect(cols).toContain("legal_name");
    expect(cols).toContain("status");
    expect(cols).toContain("tier_id");
    // Constraint/index keywords must not be treated as column names
    expect(cols).not.toContain("constraint");
    expect(cols).not.toContain("primary");
    expect(cols).not.toContain("unique");
    expect(cols).not.toContain("check");
  });

  it("ADD COLUMN extends the live set for an existing table", () => {
    const live = computeLiveColumns([
      mig(`CREATE TABLE public.tenants (id UUID PRIMARY KEY);`, "001.sql"),
      mig(`ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS ai_paused_by_platform BOOLEAN NOT NULL DEFAULT FALSE;`, "002.sql"),
    ]);
    expect(live.get("tenants")).toContain("ai_paused_by_platform");
  });

  it("DROP COLUMN removes the column from the live set (gate must catch reads after the drop)", () => {
    const live = computeLiveColumns([
      mig(`CREATE TABLE public.tenants (id UUID PRIMARY KEY, tier TEXT);`, "001.sql"),
      mig(`ALTER TABLE public.tenants DROP COLUMN IF EXISTS tier;`, "002.sql"),
    ]);
    // tier was removed — a .select("tier") from tenants is a violation
    expect(live.get("tenants")).not.toContain("tier");
    expect(live.get("tenants")).toContain("id");
  });

  it("RENAME COLUMN removes the old name and adds the new name — reads of the old name must fail", () => {
    const live = computeLiveColumns([
      mig(`CREATE TABLE public.quotes (id UUID PRIMARY KEY, cruise_line TEXT);`, "001.sql"),
      mig(`ALTER TABLE public.quotes RENAME COLUMN cruise_line TO cruise_line_id;`, "002.sql"),
    ]);
    const cols = live.get("quotes")!;
    expect(cols).not.toContain("cruise_line");
    expect(cols).toContain("cruise_line_id");
  });

  it("processes migrations in filename order — a DROP in file 003 reverses an ADD in file 002", () => {
    const live = computeLiveColumns([
      mig(`CREATE TABLE public.bookings (id UUID PRIMARY KEY);`, "001.sql"),
      mig(`ALTER TABLE public.bookings ADD COLUMN legacy_ref TEXT;`, "002.sql"),
      mig(`ALTER TABLE public.bookings DROP COLUMN IF EXISTS legacy_ref;`, "003.sql"),
    ]);
    expect(live.get("bookings")).not.toContain("legacy_ref");
  });

  it("the #1183 incident shape: tenants has tier_id but NOT tier — gate would have caught it", () => {
    const live = computeLiveColumns([
      mig(`CREATE TABLE public.tenants (
        id UUID PRIMARY KEY,
        tier_id UUID REFERENCES public.tier_definitions(id)
      );`),
    ]);
    const cols = live.get("tenants")!;
    expect(cols).toContain("tier_id");
    expect(cols).not.toContain("tier");
  });
});

// ─── parseSelectColumns ────────────────────────────────────────────────────

describe("parseSelectColumns", () => {
  it("returns bare column names from a simple comma-separated select string", () => {
    expect(parseSelectColumns("id, legal_name, status")).toEqual(["id", "legal_name", "status"]);
  });

  it("skips the wildcard * — no checkable column names", () => {
    expect(parseSelectColumns("*")).toEqual([]);
    expect(parseSelectColumns("id, *")).toEqual(["id"]);
  });

  it("skips embedded resources (tokens with parens) — they reference a related table's columns", () => {
    // .select("tier_definitions(code)") references tier_definitions.code, not tenants.code
    expect(parseSelectColumns("id, tier_definitions(code)")).toEqual(["id"]);
  });

  it("skips JSON operators -> — they reach into JSONB sub-fields, not top-level columns", () => {
    expect(parseSelectColumns("id, metadata->key")).toEqual(["id"]);
  });

  it("skips !inner / !left modifiers", () => {
    expect(parseSelectColumns("!inner, id")).toEqual(["id"]);
  });

  it("strips alias:col syntax — returns the real column name, not the output alias", () => {
    // PostgREST: alias:real_column — alias is the output key, real_column is what Postgres sees.
    // .select("uuid:id, name:legal_name") → validates ["id", "legal_name"], not the aliases.
    expect(parseSelectColumns("uuid:id, name:legal_name")).toEqual(["id", "legal_name"]);
  });
});

// ─── findSelectViolations ──────────────────────────────────────────────────

describe("findSelectViolations", () => {
  it("flags a column that is absent from the table's live set (#1183 incident shape)", () => {
    const live = new Map([["tenants", new Set(["id", "tier_id", "legal_name"])]]);
    const v = findSelectViolations(
      live,
      [src(`await db.from("tenants").select("id, tier, legal_name");`)],
    );
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ table: "tenants", column: "tier" });
  });

  it("does NOT flag a column that IS in the live set", () => {
    const live = new Map([["tenants", new Set(["id", "tier_id", "legal_name"])]]);
    const v = findSelectViolations(
      live,
      [src(`await db.from("tenants").select("id, tier_id, legal_name");`)],
    );
    expect(v).toHaveLength(0);
  });

  it("skips tables not in the live map (views, non-public schemas) — no false positives", () => {
    const live = new Map<string, Set<string>>(); // empty — no known tables
    const v = findSelectViolations(
      live,
      [src(`await db.from("some_view").select("id, computed_col");`)],
    );
    expect(v).toHaveLength(0);
  });

  it("is TABLE-AWARE: a column absent from tenants but present on bookings is not flagged on bookings reads", () => {
    const live = new Map([
      ["tenants", new Set(["id", "legal_name"])],
      ["bookings", new Set(["id", "ai_paused_by_platform"])],
    ]);
    // ai_paused_by_platform is NOT on tenants — a tenants read would fail;
    // but on the bookings read it is live and must not be flagged.
    const v = findSelectViolations(
      live,
      [src(`await db.from("bookings").select("id, ai_paused_by_platform");`)],
    );
    expect(v).toHaveLength(0);
  });

  it("window ends at the next .from() call — column names in the next query are NOT misattributed", () => {
    const live = new Map([
      ["tenants", new Set(["id", "legal_name"])],
      ["bookings", new Set(["id", "customer_name"])],
    ]);
    const content = [
      `await db.from("tenants").select("id, legal_name");`,
      `await db.from("bookings").select("id, customer_name");`,
    ].join(" ");
    // customer_name is not on tenants — but it belongs to the bookings window, not tenants.
    const v = findSelectViolations(live, [src(content)]);
    expect(v).toHaveLength(0);
  });

  it("skips embedded resources inside .select() — the gate does not resolve related-table columns", () => {
    const live = new Map([["tenants", new Set(["id", "tier_id"])]]);
    // tier_definitions(code) is an embedded resource — it references tier_definitions.code,
    // not tenants.code. The gate must not flag "code" against the tenants live set.
    const v = findSelectViolations(
      live,
      [src(`await db.from("tenants").select("id, tier_id, tier_definitions(code)");`)],
    );
    expect(v).toHaveLength(0);
  });

  describe("filter and ordering arguments (#610)", () => {
    const live = new Map([
      ["rag_retrieval_log", new Set(["id", "occurred_at", "tenant_id"])],
    ]);

    it("mutation: the escaped #562 shape `.lt(\"created_at\")` on rag_retrieval_log fails the gate", () => {
      const v = findSelectViolations(live, [
        src(`await db.from("rag_retrieval_log").delete().lt("created_at", cutoffIso);`),
      ]);
      expect(v).toHaveLength(1);
      expect(v[0]).toMatchObject({ table: "rag_retrieval_log", column: "created_at" });
    });

    it("passes the fixed shape `.lt(\"occurred_at\")`", () => {
      const v = findSelectViolations(live, [
        src(`await db.from("rag_retrieval_log").delete().lt("occurred_at", cutoffIso);`),
      ]);
      expect(v).toHaveLength(0);
    });

    it.each(["eq", "neq", "gt", "gte", "lte", "like", "ilike", "is", "in", "not", "order"])(
      "checks the first argument of .%s()",
      (method) => {
        const v = findSelectViolations(live, [
          src(`await db.from("rag_retrieval_log").select("id").${method}("bogus_col", 1);`),
        ]);
        expect(v.map((x) => x.column)).toEqual(["bogus_col"]);
      },
    );

    it("does not flag dotted foreign-table filters or comment prose", () => {
      const v = findSelectViolations(live, [
        src(
          [
            `// the old \`.lt("created_at", cutoff)\` never matched`,
            `await db.from("rag_retrieval_log").select("id").eq("conversations.user_id", u);`,
          ].join("\n"),
        ),
      ]);
      expect(v).toHaveLength(0);
    });

    it.each([
      "likeAllOf",
      "likeAnyOf",
      "ilikeAllOf",
      "ilikeAnyOf",
      "isDistinct",
      "notIn",
      "regexMatch",
      "regexIMatch",
    ])("checks the first argument of the column-first method .%s()", (method) => {
      const v = findSelectViolations(live, [
        src(`await db.from("rag_retrieval_log").select("id").${method}("bogus_col", x);`),
      ]);
      expect(v.map((x) => x.column)).toEqual(["bogus_col"]);
    });

    describe("comment blanking", () => {
      const violations = (code: string) =>
        findSelectViolations(live, [src(code)]).map((x) => x.column);

      it("ignores a filter that only appears in a line comment after the .from() call", () => {
        expect(
          violations(
            `await db.from("rag_retrieval_log")\n  // .lt("created_at", cutoff)\n  .select("id");`,
          ),
        ).toEqual([]);
      });

      it("ignores a filter that only appears in a block comment after the .from() call", () => {
        expect(
          violations(`await db.from("rag_retrieval_log").select("id") /* .eq("bogus", 1) */;`),
        ).toEqual([]);
      });

      it("ignores a select list that only appears in a trailing comment", () => {
        expect(
          violations(`await db.from("rag_retrieval_log").select("id"); // was .select("bogus")`),
        ).toEqual([]);
      });

      it("still reports a real filter after a comment containing an apostrophe", () => {
        expect(
          violations(
            `await db.from("rag_retrieval_log")\n  // don't use created_at\n  .lt("created_at", x);`,
          ),
        ).toEqual(["created_at"]);
      });

      it("does not let ` //` inside a string literal hide a later filter on the same line", () => {
        expect(
          violations(
            `await db.from("rag_retrieval_log").eq("tenant_id", "a // b").lt("created_at", x);`,
          ),
        ).toEqual(["created_at"]);
      });

      it("does not let ` //` inside a template literal hide a later filter", () => {
        expect(
          violations(
            "await db.from(\"rag_retrieval_log\").eq(\"tenant_id\", `a // ${t}`).lt(\"created_at\", x);",
          ),
        ).toEqual(["created_at"]);
      });

      it("treats code inside a template ${...} as code, with nested braces", () => {
        expect(
          violations(
            "await db.from(\"rag_retrieval_log\").eq(\"tenant_id\", `${f({ a: 1 })} // x`).lt(\"created_at\", x);",
          ),
        ).toEqual(["created_at"]);
      });

      it("does not let `/*` inside a string pair with a later `*/` and hide the filter between", () => {
        expect(
          violations(
            `await db.from("rag_retrieval_log").eq("tenant_id", "/*").lt("created_at", x); /* done */`,
          ),
        ).toEqual(["created_at"]);
      });

      it("handles an escaped quote inside a string before a comment-looking sequence", () => {
        expect(
          violations(
            `await db.from("rag_retrieval_log").eq("tenant_id", "say \\"hi\\" // x").lt("created_at", x);`,
          ),
        ).toEqual(["created_at"]);
      });
    });

    it("reports the line of the filter call", () => {
      const v = findSelectViolations(live, [
        src(`await db\n  .from("rag_retrieval_log")\n  .select("id")\n  .gte("created_at", x);`),
      ]);
      expect(v[0].line).toBe(4);
    });
  });
});

// ─── parseExceptions ────────────────────────────────────────────────────────

describe("parseExceptions", () => {
  it("honors `table.column # reason` entries and lowercases the key", () => {
    expect(parseExceptions("Tenants.Tier # pre-existing violation — tracked in #1190\n")).toEqual(
      new Set(["tenants.tier"]),
    );
  });

  it("ignores entries with no reason (requires explicit documentation)", () => {
    expect(parseExceptions("tenants.tier\n")).toEqual(new Set());
  });

  it("ignores comment lines starting with #", () => {
    expect(parseExceptions("# header\ntenants.tier # reason")).toEqual(new Set(["tenants.tier"]));
  });
});

describe("findUnusedExceptions", () => {
  const v = (table: string, column: string) => ({ table, column });

  it("returns nothing when every entry matches a violation", () => {
    expect(findUnusedExceptions(new Set(["a.b"]), [v("a", "b")])).toEqual([]);
  });

  it("names an entry that matches no violation", () => {
    expect(findUnusedExceptions(new Set(["a.b", "c.d"]), [v("a", "b")])).toEqual(["c.d"]);
  });

  it("returns nothing for an empty exception set", () => {
    expect(findUnusedExceptions(new Set(), [v("a", "b")])).toEqual([]);
  });
});

describe("check-column-readers CLI: unused exception entries (#730)", () => {
  const root = path.resolve(__dirname, "../../..");
  const tsx = path.join(root, "node_modules", ".bin", "tsx");
  const run = (exceptions: string, reader = `await db.from("widgets").select("id, used");`) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exc-730-"));
    try {
      const w = (rel: string, body: string) => {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), body);
      };
      w("apps/main/supabase/migrations/001.sql", "CREATE TABLE public.widgets (id uuid, name text);");
      w("apps/main/src/reader.ts", reader);
      w("db/column-reader-exceptions.txt", exceptions);
      return spawnSync(tsx, [path.join(root, "scripts/check-column-readers.ts")], { cwd: dir, encoding: "utf8" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it("passes with a used entry", () => {
    expect(run("widgets.used # deliberate\n").status).toBe(0);
  });

  it("passes with a blank or comment-only file", () => {
    const clean = `await db.from("widgets").select("id");`;
    expect(run("", clean).status).toBe(0);
    expect(run("# nothing here\n\n", clean).status).toBe(0);
  });

  it("fails, names the entry and says to delete it when no reader violates it", () => {
    const r = run("widgets.used # deliberate\nwidgets.ghost # stale\n");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("widgets.ghost");
    expect(r.stderr).not.toContain("widgets.used");
    expect(r.stderr).toMatch(/[Dd]elete/);
  });
});
