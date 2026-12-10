// #559 — GET /api/admin/inbound-emails/[id]/attachments/[attachmentId].
//
// Pins the authorization and identifier-scoping contract: superadmin-only gate
// first (the real assert-platform-admin module runs; only its session and
// platform_admins lookup are faked); the provider email id comes from OUR inbound_emails row (never
// the caller); the attachment id must be one recorded on that row; the read
// runs inside an audited platform-admin operation; and no blob is stored.

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchAttachment: vi.fn(),
  row: null as unknown,
  rowError: null as unknown,
  filters: [] as [string, string][],
  selected: [] as string[],
  auditOptions: [] as unknown[],
  role: null as string | null,
}));

// x-test-role drives the real gate: absent = no session (401), "none" = a
// signed-in user who is not in platform_admins, anything else = that role.
vi.mock("@/lib/auth/ssr-client", () => ({
  createRequestScopedClient: (req: Request) => {
    mocks.role = req.headers.get("x-test-role");
    return {
      auth: {
        getUser: async () =>
          mocks.role
            ? { data: { user: { id: "admin-1" } }, error: null }
            : { data: { user: null }, error: { message: "no session" } },
      },
    };
  },
}));
vi.mock("@/lib/db/service-role-client", () => ({
  createServiceRoleClient: () => ({
    from: (table: string) => {
      if (table !== "platform_admins") throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: mocks.role === "none" ? null : { auth_user_id: "admin-1", role: mocks.role },
              error: null,
            }),
          }),
        }),
      };
    },
  }),
}));

vi.mock("@/lib/db/platform-admin-client", () => ({
  withPlatformAdminAudit: vi.fn(async (opts: unknown, fn: (db: unknown) => Promise<unknown>) => {
    mocks.auditOptions.push(opts);
    return fn({
      from: (table: string) => {
        if (table !== "inbound_emails") throw new Error(`unexpected table ${table}`);
        return {
          select: (cols: string) => {
            mocks.selected.push(cols);
            return {
              eq: (col: string, val: string) => {
                mocks.filters.push([col, val]);
                return { maybeSingle: () => Promise.resolve({ data: mocks.row, error: mocks.rowError }) };
              },
            };
          },
        };
      },
    });
  }),
}));

vi.mock("@/lib/email/inbound", () => ({ fetchReceivedEmailAttachment: mocks.fetchAttachment }));

import { GET } from "@/app/api/admin/inbound-emails/[id]/attachments/[attachmentId]/route";

const INBOUND_ID = "11111111-2222-4333-8444-555555555555";
const SIGNED = {
  filename: "deck-plan.pdf",
  content_type: "application/pdf",
  size: 4096,
  download_url: "https://cdn.resend.app/prov-1/attachments/att-1?signature=sig",
  // timebomb-audited: provider expires_at is only echoed back; never compared with the clock
  expires_at: "2026-12-10T01:00:00.000Z",
};

function call(id: string, attachmentId: string, role: string | null = "superadmin"): Promise<Response> {
  const headers: Record<string, string> = role ? { "x-test-role": role } : {};
  return GET(new Request(`http://test/api/admin/inbound-emails/${id}/attachments/${attachmentId}`, { headers }), {
    params: Promise.resolve({ id, attachmentId }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.row = { provider_message_id: "prov-1", attachments: [{ id: "att-1", filename: "deck-plan.pdf" }] };
  mocks.rowError = null;
  mocks.filters = [];
  mocks.selected = [];
  mocks.auditOptions = [];
  mocks.fetchAttachment.mockResolvedValue(SIGNED);
});

describe("GET /api/admin/inbound-emails/[id]/attachments/[attachmentId]", () => {
  it("401s without an admin session and never reads the row or calls Resend", async () => {
    const res = await call(INBOUND_ID, "att-1", null);
    expect(res.status).toBe(401);
    expect(mocks.filters).toEqual([]);
    expect(mocks.fetchAttachment).not.toHaveBeenCalled();
  });

  it("403s a signed-in user who is not a platform admin", async () => {
    const res = await call(INBOUND_ID, "att-1", "none");
    expect(res.status).toBe(403);
    expect(mocks.fetchAttachment).not.toHaveBeenCalled();
  });

  // Operator ruling on PR #702: attachment bytes are superadmin only, although
  // reviewer and support may see the inbound-email list (email_samples area).
  it.each(["reviewer", "support", "finance"])("403s the %s role before reading the row or calling Resend", async (role) => {
    const res = await call(INBOUND_ID, "att-1", role);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "insufficient_role" });
    expect(mocks.filters).toEqual([]);
    expect(mocks.auditOptions).toEqual([]);
    expect(mocks.fetchAttachment).not.toHaveBeenCalled();
  });

  it("returns a superadmin the signed URL using the provider id from OUR row, inside an audited admin operation", async () => {
    const res = await call(INBOUND_ID, "att-1");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual(SIGNED);
    expect(mocks.filters).toEqual([["id", INBOUND_ID]]);
    expect(mocks.selected).toEqual(["provider_message_id, attachments:raw_payload->attachments"]);
    expect(mocks.fetchAttachment).toHaveBeenCalledWith("prov-1", "att-1");
    expect(mocks.auditOptions).toEqual([
      { admin_user_id: "admin-1", reason: "cross_tenant_admin", operation: "inbound_emails.attachment_fetch" },
    ]);
  });

  it("404s an attachment id that is not recorded on that inbound row (no arbitrary provider fetch)", async () => {
    const res = await call(INBOUND_ID, "att-from-another-email");
    expect(res.status).toBe(404);
    expect(mocks.fetchAttachment).not.toHaveBeenCalled();
  });

  it("404s when the inbound row does not exist", async () => {
    mocks.row = null;
    const res = await call(INBOUND_ID, "att-1");
    expect(res.status).toBe(404);
    expect(mocks.fetchAttachment).not.toHaveBeenCalled();
  });

  it("404s a malformed inbound id without querying", async () => {
    const res = await call("not-a-uuid", "att-1");
    expect(res.status).toBe(404);
    expect(mocks.filters).toEqual([]);
  });

  it("404s when the recorded attachment list is missing or malformed", async () => {
    mocks.row = { provider_message_id: "prov-1", attachments: "garbage" };
    expect((await call(INBOUND_ID, "att-1")).status).toBe(404);
    mocks.row = { provider_message_id: "prov-1", attachments: null };
    expect((await call(INBOUND_ID, "att-1")).status).toBe(404);
    expect(mocks.fetchAttachment).not.toHaveBeenCalled();
  });

  it("502s when Resend cannot supply the attachment", async () => {
    mocks.fetchAttachment.mockResolvedValue(null);
    const res = await call(INBOUND_ID, "att-1");
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "attachment_unavailable" });
  });

  it("does not echo a raw DB error", async () => {
    mocks.rowError = { message: "relation secret_internal does not exist", code: "42P01" };
    const res = await call(INBOUND_ID, "att-1");
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await res.text()).not.toContain("secret_internal");
  });
});
