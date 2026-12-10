// §12.2 — GET /api/crm/contacts/[id]/relationships (#1065).
//
// Intent under test:
//   1. GET returns the relationship list for a contact scoped to the tenant.
//   2. GET on a contact with no relationships returns an empty array (not 404).
//   3. GET on a contact that is not in the caller's tenant returns 404 without reading
//      relationships: "empty list" would confirm a foreign contact id as the caller's own.
//   4. POST creates a relationship with a valid canonical type.
//   5. POST rejects an unknown to_contact_id format (non-UUID) with 400.
//   6. POST returns 404 and inserts nothing unless BOTH ends are contacts of the caller's
//      tenant: the foreign keys only require that a contact exists somewhere.
//   7. POST returns 409 when the relationship already exists (unique constraint).
//   8. DELETE removes the relationship and returns 204.
//   9. DELETE that removes no row returns 404, not a 204 that claims a deletion.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  assertPermission: vi.fn(),
  dbSelect: vi.fn(),
  dbInsert: vi.fn(),
  dbDelete: vi.fn(),
  from: vi.fn(),
  insertRow: vi.fn(),
  contactById: vi.fn(),
  contactsIn: vi.fn(),
}));

vi.mock("@/lib/auth/assert-permission", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/assert-permission")>(
    "@/lib/auth/assert-permission",
  );
  return { ...actual, assertPermission: mocks.assertPermission };
});

// Tenant client: chains that GET uses — .select().eq().order()
// POST uses — .insert().select().single()
// DELETE uses — .delete().eq().eq().select()
// contacts (existence in the caller's tenant): GET — .select().eq().maybeSingle(),
// POST — .select().in().limit()
vi.mock("@/lib/db/tenant-client", () => ({
  tenantClient: () => ({
    from: (table: string) => {
      mocks.from(table);
      if (table === "contacts") {
        return {
          select: () => ({
            eq: (col: string, val: string) => ({ maybeSingle: () => mocks.contactById(col, val) }),
            in: (col: string, ids: string[]) => ({ limit: () => mocks.contactsIn(col, ids) }),
          }),
        };
      }
      if (table !== "contact_relationships") return {};
      return {
        select: () => ({
          eq: () => ({
            order: () => mocks.dbSelect(),
            single: () => mocks.dbInsert(),
          }),
          single: () => mocks.dbInsert(),
        }),
        insert: (row: unknown) => {
          mocks.insertRow(row);
          return {
            select: () => ({
              single: () => mocks.dbInsert(),
            }),
          };
        },
        delete: () => ({
          eq: () => ({
            eq: () => ({ select: () => mocks.dbDelete() }),
          }),
        }),
      };
    },
  }),
}));

const CTX = { tenant_id: "t-1", user_id: "u-1" };

function makeGetReq(contactId: string) {
  return new Request(`http://localhost/api/crm/contacts/${contactId}/relationships`);
}

function makePostReq(contactId: string, body: unknown) {
  return new Request(`http://localhost/api/crm/contacts/${contactId}/relationships`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeDeleteReq(contactId: string, relId: string) {
  return new Request(`http://localhost/api/crm/contacts/${contactId}/relationships/${relId}`, {
    method: "DELETE",
  });
}

const CONTACT_ID = "c0000000-0000-0000-0000-000000000001";
const REL_ID = "r0000000-0000-0000-0000-000000000001";
const OTHER_CONTACT_ID = "c0000000-0000-0000-0000-000000000002";

describe("GET /api/crm/contacts/[id]/relationships", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertPermission.mockResolvedValue({ ctx: CTX, user: { id: CTX.user_id } });
    mocks.contactById.mockResolvedValue({ data: { id: CONTACT_ID }, error: null });
  });

  it("returns the relationship list for the contact", async () => {
    const row = {
      id: REL_ID,
      to_contact_id: OTHER_CONTACT_ID,
      relationship_type: "spouse",
      notes: null,
      source: "manual",
      confidence: null,
      created_at: "2026-01-01T00:00:00Z",
    };
    mocks.dbSelect.mockResolvedValue({ data: [row], error: null });

    const { GET } = await import("@/app/api/crm/contacts/[id]/relationships/route");
    const res = await GET(makeGetReq(CONTACT_ID), {
      params: Promise.resolve({ id: CONTACT_ID }),
    });

    expect(res.status).toBe(200);
    const body: { relationships: unknown[] } = await res.json();
    expect(body.relationships).toHaveLength(1);
    expect(body.relationships[0]).toMatchObject({ relationship_type: "spouse" });
  });

  it("returns empty array when no relationships exist", async () => {
    mocks.dbSelect.mockResolvedValue({ data: [], error: null });

    const { GET } = await import("@/app/api/crm/contacts/[id]/relationships/route");
    const res = await GET(makeGetReq(CONTACT_ID), {
      params: Promise.resolve({ id: CONTACT_ID }),
    });

    expect(res.status).toBe(200);
    const body: { relationships: unknown[] } = await res.json();
    expect(body.relationships).toEqual([]);
  });

  it("returns 500 when the DB query errors", async () => {
    mocks.dbSelect.mockResolvedValue({ data: null, error: { message: "db timeout" } });

    const { GET } = await import("@/app/api/crm/contacts/[id]/relationships/route");
    const res = await GET(makeGetReq(CONTACT_ID), {
      params: Promise.resolve({ id: CONTACT_ID }),
    });

    expect(res.status).toBe(500);
  });

  it("returns 404 and never reads relationships when the contact is not in the caller's tenant", async () => {
    mocks.contactById.mockResolvedValue({ data: null, error: null });
    // Staged so that a route skipping the contact check would answer 200 with this row.
    mocks.dbSelect.mockResolvedValue({ data: [{ id: REL_ID }], error: null });

    const { GET } = await import("@/app/api/crm/contacts/[id]/relationships/route");
    const res = await GET(makeGetReq(CONTACT_ID), {
      params: Promise.resolve({ id: CONTACT_ID }),
    });

    expect(res.status).toBe(404);
    const body: { error: string } = await res.json();
    expect(body.error).toBe("contact_not_found");
    expect(mocks.contactById).toHaveBeenCalledWith("id", CONTACT_ID);
    expect(mocks.from).not.toHaveBeenCalledWith("contact_relationships");
  });

  it("returns 500 and never reads relationships when the contact lookup errors", async () => {
    mocks.contactById.mockResolvedValue({ data: null, error: { message: "db timeout" } });

    const { GET } = await import("@/app/api/crm/contacts/[id]/relationships/route");
    const res = await GET(makeGetReq(CONTACT_ID), {
      params: Promise.resolve({ id: CONTACT_ID }),
    });

    expect(res.status).toBe(500);
    expect(mocks.from).not.toHaveBeenCalledWith("contact_relationships");
  });
});

describe("POST /api/crm/contacts/[id]/relationships", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertPermission.mockResolvedValue({ ctx: CTX, user: { id: CTX.user_id } });
    // The tenant client returns only this tenant's rows: by default every requested contact.
    mocks.contactsIn.mockImplementation(async (_col: string, ids: string[]) => ({
      data: ids.map((id) => ({ id })),
      error: null,
    }));
  });

  it("creates a relationship with a canonical type", async () => {
    const created = {
      id: REL_ID,
      from_contact_id: CONTACT_ID,
      to_contact_id: OTHER_CONTACT_ID,
      relationship_type: "spouse",
    };
    mocks.dbInsert.mockResolvedValue({ data: created, error: null });

    const { POST } = await import("@/app/api/crm/contacts/[id]/relationships/route");
    const res = await POST(
      makePostReq(CONTACT_ID, { to_contact_id: OTHER_CONTACT_ID, relationship_type: "spouse" }),
      { params: Promise.resolve({ id: CONTACT_ID }) },
    );

    expect(res.status).toBe(201);
    const body: { relationship_type: string } = await res.json();
    expect(body.relationship_type).toBe("spouse");
    expect(mocks.contactsIn).toHaveBeenCalledWith("id", [CONTACT_ID, OTHER_CONTACT_ID]);
    expect(mocks.insertRow).toHaveBeenCalledWith(
      expect.objectContaining({ from_contact_id: CONTACT_ID, to_contact_id: OTHER_CONTACT_ID }),
    );
  });

  it.each([
    ["the target contact (to_contact_id)", CONTACT_ID],
    ["the source contact (path id)", OTHER_CONTACT_ID],
  ])("returns 404 and inserts nothing when %s is not in the caller's tenant", async (_missing, presentId) => {
    // Only one of the two ids resolves in this tenant; the other belongs to someone else.
    mocks.contactsIn.mockResolvedValue({ data: [{ id: presentId }], error: null });
    mocks.dbInsert.mockResolvedValue({ data: { id: REL_ID }, error: null });

    const { POST } = await import("@/app/api/crm/contacts/[id]/relationships/route");
    const res = await POST(
      makePostReq(CONTACT_ID, { to_contact_id: OTHER_CONTACT_ID, relationship_type: "spouse" }),
      { params: Promise.resolve({ id: CONTACT_ID }) },
    );

    expect(res.status).toBe(404);
    const body: { error: string } = await res.json();
    expect(body.error).toBe("contact_not_found");
    expect(mocks.insertRow).not.toHaveBeenCalled();
  });

  it("checks a self-relationship against one contact and proceeds to the insert", async () => {
    // WHY: from == to is one distinct contact, so one row back is a full match. Comparing
    // the row count against 2 would turn this into a false contact_not_found.
    mocks.dbInsert.mockResolvedValue({ data: { id: REL_ID, relationship_type: "other" }, error: null });

    const { POST } = await import("@/app/api/crm/contacts/[id]/relationships/route");
    const res = await POST(
      makePostReq(CONTACT_ID, { to_contact_id: CONTACT_ID, relationship_type: "other" }),
      { params: Promise.resolve({ id: CONTACT_ID }) },
    );

    expect(mocks.contactsIn).toHaveBeenCalledWith("id", [CONTACT_ID]);
    expect(mocks.insertRow).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(201);
  });

  it("returns 500 and inserts nothing when the contact lookup errors", async () => {
    mocks.contactsIn.mockResolvedValue({ data: null, error: { message: "db timeout" } });

    const { POST } = await import("@/app/api/crm/contacts/[id]/relationships/route");
    const res = await POST(
      makePostReq(CONTACT_ID, { to_contact_id: OTHER_CONTACT_ID, relationship_type: "spouse" }),
      { params: Promise.resolve({ id: CONTACT_ID }) },
    );

    expect(res.status).toBe(500);
    expect(mocks.insertRow).not.toHaveBeenCalled();
  });

  it("rejects a non-UUID to_contact_id with 400", async () => {
    const { POST } = await import("@/app/api/crm/contacts/[id]/relationships/route");
    const res = await POST(
      makePostReq(CONTACT_ID, { to_contact_id: "not-a-uuid", relationship_type: "friend" }),
      { params: Promise.resolve({ id: CONTACT_ID }) },
    );
    expect(res.status).toBe(400);
  });

  it("returns 409 when relationship already exists (unique constraint)", async () => {
    mocks.dbInsert.mockResolvedValue({ data: null, error: { code: "23505", message: "unique" } });

    const { POST } = await import("@/app/api/crm/contacts/[id]/relationships/route");
    const res = await POST(
      makePostReq(CONTACT_ID, { to_contact_id: OTHER_CONTACT_ID, relationship_type: "sibling" }),
      { params: Promise.resolve({ id: CONTACT_ID }) },
    );
    expect(res.status).toBe(409);
    const body: { error: string } = await res.json();
    expect(body.error).toBe("relationship_already_exists");
  });
});

describe("DELETE /api/crm/contacts/[id]/relationships/[rel_id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertPermission.mockResolvedValue({ ctx: CTX, user: { id: CTX.user_id } });
  });

  it("removes the relationship and returns 204", async () => {
    mocks.dbDelete.mockResolvedValue({ data: [{ id: REL_ID }], error: null });

    const { DELETE } = await import("@/app/api/crm/contacts/[id]/relationships/[rel_id]/route");
    const res = await DELETE(makeDeleteReq(CONTACT_ID, REL_ID), {
      params: Promise.resolve({ id: CONTACT_ID, rel_id: REL_ID }),
    });
    expect(res.status).toBe(204);
  });

  it("returns 404 when no row was deleted (unknown id, another contact's, or another tenant's)", async () => {
    // WHY: a delete that matches nothing returns error: null, so without the row count a
    // caller would be told a relationship was removed when nothing was.
    mocks.dbDelete.mockResolvedValue({ data: [], error: null });

    const { DELETE } = await import("@/app/api/crm/contacts/[id]/relationships/[rel_id]/route");
    const res = await DELETE(makeDeleteReq(CONTACT_ID, REL_ID), {
      params: Promise.resolve({ id: CONTACT_ID, rel_id: REL_ID }),
    });
    expect(res.status).toBe(404);
    const body: { error: string } = await res.json();
    expect(body.error).toBe("relationship_not_found");
  });

  it("returns 500 when the DB delete errors", async () => {
    mocks.dbDelete.mockResolvedValue({ data: null, error: { message: "db error" } });

    const { DELETE } = await import("@/app/api/crm/contacts/[id]/relationships/[rel_id]/route");
    const res = await DELETE(makeDeleteReq(CONTACT_ID, REL_ID), {
      params: Promise.resolve({ id: CONTACT_ID, rel_id: REL_ID }),
    });
    expect(res.status).toBe(500);
  });
});
