// BP37 §37.2 — POST /api/tasks.
//
// Intent: a task's contact/quote/booking/conversation/assignee columns are foreign keys, which
// only prove the record exists somewhere. The route looks each supplied reference up through
// the tenant client first, so a record the caller cannot see is "not found" and nothing is written.

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  found: true,
  missingTable: null as string | null,
  lookupError: null as { message: string } | null,
  lookup: vi.fn(),
  insert: vi.fn(),
  gate: vi.fn(),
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

vi.mock("@/lib/db/service-role-client", () => ({ createServiceRoleClient: () => ({}) }));
vi.mock("@/lib/tasks/tier-gate", () => ({ assertAssignmentAllowed: h.gate }));

vi.mock("@/lib/db/tenant-client", () => ({
  tenantClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: (col: string, val: unknown) => {
          h.lookup(table, col, val);
          return {
            maybeSingle: async () => ({
              data: h.found && table !== h.missingTable ? { id: val } : null,
              error: h.lookupError,
            }),
          };
        },
      }),
      insert: (row: Record<string, unknown>) => {
        h.insert(table, row);
        return { select: () => ({ single: async () => ({ data: { id: "task-1", ...row }, error: null }) }) };
      },
    }),
  }),
}));

import { POST } from "@/app/api/tasks/route";

const REF = "90000000-0000-0000-0000-000000000001";
const USER = "90000000-0000-0000-0000-000000000002";

function req(body: Record<string, unknown>): Request {
  return new Request("https://tenant.example.com/api/tasks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const BASE = { title: "Call", task_type: "call" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.found = true;
  h.missingTable = null;
  h.lookupError = null;
  h.gate.mockResolvedValue({ ok: true });
});

describe("POST /api/tasks — reference lookups", () => {
  it.each([
    ["contact_id", "contacts"],
    ["quote_id", "quotes"],
    ["booking_id", "bookings"],
    ["conversation_id", "conversations"],
  ])("%s: looks the record up in %s through the tenant client, then inserts", async (field, table) => {
    const res = await POST(req({ ...BASE, [field]: REF }));

    expect(res.status).toBe(201);
    expect(h.lookup).toHaveBeenCalledWith(table, "id", REF);
    expect(h.insert).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["contact_id", "contacts"],
    ["quote_id", "quotes"],
    ["booking_id", "bookings"],
    ["conversation_id", "conversations"],
  ])("%s: 404 reference_not_found and no insert when the %s lookup returns no row", async (field, table) => {
    h.found = false;

    const res = await POST(req({ ...BASE, [field]: REF }));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "reference_not_found" });
    expect(h.lookup).toHaveBeenCalledWith(table, "id", REF);
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("assigned_to_user_id: looked up in users; 404 reference_not_found and no insert when no row", async () => {
    h.missingTable = "users";

    const res = await POST(req({ ...BASE, contact_id: REF, assigned_to_user_id: USER }));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "reference_not_found" });
    expect(h.lookup).toHaveBeenCalledWith("users", "id", USER);
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("looks up every supplied reference, not just the first", async () => {
    const res = await POST(req({ ...BASE, contact_id: REF, assigned_to_user_id: USER }));

    expect(res.status).toBe(201);
    expect(h.lookup).toHaveBeenCalledWith("contacts", "id", REF);
    expect(h.lookup).toHaveBeenCalledWith("users", "id", USER);
  });

  it("500 and no insert when a lookup errors (a failed check is not treated as found)", async () => {
    h.lookupError = { message: "connection reset" };

    const res = await POST(req({ ...BASE, contact_id: REF }));

    expect(res.status).toBe(500);
    expect(h.insert).not.toHaveBeenCalled();
  });
});
