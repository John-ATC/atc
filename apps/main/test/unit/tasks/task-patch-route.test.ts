// BP37 §37.2 — PATCH /api/tasks/[id].
//
// Intent: the tenant client scopes the update to the caller's tenant, so an id that
// belongs to another tenant (or to nobody) updates zero rows. That is "not found" (404),
// not a server error: with .single() PostgREST reports zero rows as PGRST116 and the
// route answered 500.

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  dbError: null as { message: string } | null,
  from: vi.fn(),
  update: vi.fn(),
  eq: vi.fn(),
  assignee: null as { id: string } | null,
  assigneeError: null as { message: string } | null,
  lookupEq: vi.fn(),
}));

vi.mock("@/lib/auth/assert-permission", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/assert-permission")>(
    "@/lib/auth/assert-permission",
  );
  return {
    ...actual,
    assertPermission: vi.fn(async () => ({ ctx: { tenant_id: "t-1" }, user: { id: "u-1" } })),
  };
});

// Models PostgREST on an update: with zero rows matched, .single() is an error (PGRST116)
// and .maybeSingle() is a null row.
vi.mock("@/lib/db/tenant-client", () => ({
  tenantClient: () => ({
    from: (table: string) => {
      h.from(table);
      return {
        select: () => ({
          eq: (col: string, val: unknown) => {
            h.lookupEq(table, col, val);
            return {
              maybeSingle: async () => ({ data: h.assignee, error: h.assigneeError }),
            };
          },
        }),
        update: (payload: Record<string, unknown>) => {
          h.update(payload);
          return {
            eq: (col: string, val: unknown) => {
              h.eq(col, val);
              return {
                select: () => ({
                  single: async () => {
                    if (h.dbError) return { data: null, error: h.dbError };
                    return h.row
                      ? { data: { ...h.row, ...payload }, error: null }
                      : { data: null, error: { code: "PGRST116", message: "0 rows" } };
                  },
                  maybeSingle: async () => {
                    if (h.dbError) return { data: null, error: h.dbError };
                    return { data: h.row ? { ...h.row, ...payload } : null, error: null };
                  },
                }),
              };
            },
          };
        },
      };
    },
  }),
}));

import { PATCH } from "@/app/api/tasks/[id]/route";

const ID = "70000000-0000-0000-0000-000000000001";
const ASSIGNEE = "80000000-0000-0000-0000-000000000002";

function req(body: Record<string, unknown>): Request {
  return new Request(`https://tenant.example.com/api/tasks/${ID}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
const PARAMS = { params: Promise.resolve({ id: ID }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.row = { id: ID, title: "Old", status: "open" };
  h.dbError = null;
  h.assignee = { id: ASSIGNEE };
  h.assigneeError = null;
});

describe("PATCH /api/tasks/[id]", () => {
  it("updates the task by id and returns the updated row", async () => {
    const res = await PATCH(req({ title: "Call the client" }), PARAMS);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: ID, title: "Call the client" });
    expect(h.from).toHaveBeenCalledWith("tasks");
    expect(h.update).toHaveBeenCalledWith(expect.objectContaining({ title: "Call the client" }));
    expect(h.eq).toHaveBeenCalledWith("id", ID);
  });

  it("returns 404 not_found, not 500, when the task is not in the caller's tenant (zero rows updated)", async () => {
    h.row = null;

    const res = await PATCH(req({ title: "Call the client" }), PARAMS);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("still fails loud (500) on a real DB error — a failed write is not reported as not_found", async () => {
    h.dbError = { message: "connection reset" };

    const res = await PATCH(req({ title: "Call the client" }), PARAMS);

    expect(res.status).toBe(500);
  });

  it("stamps completed_at when the status moves to completed", async () => {
    const res = await PATCH(req({ status: "completed" }), PARAMS);

    expect(res.status).toBe(200);
    expect(h.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed", completed_at: expect.any(String) }),
    );
  });

  it("returns 400 and writes nothing for an invalid body", async () => {
    const res = await PATCH(req({ status: "nonsense" }), PARAMS);

    expect(res.status).toBe(400);
    expect(h.update).not.toHaveBeenCalled();
  });

  // WHY: the foreign key only requires that the user exists somewhere, so the route must confirm
  // the assignee is visible through the tenant client before handing the task to them.
  it("assigns to a user the tenant client can see, looking the user up by id before the update", async () => {
    const res = await PATCH(req({ assigned_to_user_id: ASSIGNEE }), PARAMS);

    expect(res.status).toBe(200);
    expect(h.lookupEq).toHaveBeenCalledWith("users", "id", ASSIGNEE);
    expect(h.update).toHaveBeenCalledWith(expect.objectContaining({ assigned_to_user_id: ASSIGNEE }));
  });

  it("returns 404 assignee_not_found and updates nothing when the assignee lookup returns no row", async () => {
    h.assignee = null;

    const res = await PATCH(req({ assigned_to_user_id: ASSIGNEE }), PARAMS);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "assignee_not_found" });
    expect(h.update).not.toHaveBeenCalled();
  });

  it("returns 500 and updates nothing when the assignee lookup errors", async () => {
    h.assigneeError = { message: "connection reset" };

    const res = await PATCH(req({ assigned_to_user_id: ASSIGNEE }), PARAMS);

    expect(res.status).toBe(500);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("unassigning (null) performs no user lookup and still updates", async () => {
    h.assignee = null;

    const res = await PATCH(req({ assigned_to_user_id: null }), PARAMS);

    expect(res.status).toBe(200);
    expect(h.lookupEq).not.toHaveBeenCalled();
    expect(h.update).toHaveBeenCalledWith(expect.objectContaining({ assigned_to_user_id: null }));
  });
});
