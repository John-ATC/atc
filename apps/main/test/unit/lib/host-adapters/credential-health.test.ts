// The banner's audit_log read once filtered on `created_at`, a column the table
// has never had (it is `occurred_at`). The read destructured only `data`, so the
// resulting 42703 looked like "no decryption failures" and the banner stayed
// healthy. These tests pin the column and the fail-closed error path (#610).

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  gte: vi.fn(),
  auditResult: { data: [] as unknown, error: null as unknown },
  configsResult: null as { data: unknown; error: unknown } | null,
}));

vi.mock("@/lib/db/service-role-client", () => ({
  createServiceRoleClient: () => ({
    from(table: string) {
      if (table === "tenant_host_configs") {
        return {
          select: () => ({
            eq: () => ({
              eq: async () =>
                mocks.configsResult ?? {
                  data: [
                    { adapter_id: "host-a", credential_status: "active" },
                    { adapter_id: "host-b", credential_status: "active" },
                  ],
                  error: null,
                },
            }),
          }),
        };
      }
      if (table === "audit_log") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                gte: (...args: unknown[]) => {
                  mocks.gte(...args);
                  return Promise.resolve(mocks.auditResult);
                },
              }),
            }),
          }),
        };
      }
      throw new Error(`unexpected table: ${table}`);
    },
  }),
}));

import { getTenantCredentialHealth } from "@/lib/host-adapters/credential-health";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auditResult = { data: [], error: null };
  mocks.configsResult = null;
});

describe("getTenantCredentialHealth — audit_log read", () => {
  it("filters the 24h window on occurred_at, the column audit_log actually has", async () => {
    await getTenantCredentialHealth("tenant-1");
    expect(mocks.gte).toHaveBeenCalledTimes(1);
    expect(mocks.gte.mock.calls[0]?.[0]).toBe("occurred_at");
  });

  it("reports healthy when the read succeeds and finds no decryption failures", async () => {
    const health = await getTenantCredentialHealth("tenant-1");
    expect(health).toEqual({ status: "healthy", affected_adapters: [] });
  });

  it("fails closed: a failed audit_log read reports degraded for every active adapter", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.auditResult = {
      data: null,
      error: { code: "42703", message: 'column "created_at" does not exist' },
    };

    const health = await getTenantCredentialHealth("tenant-1");

    expect(health.status).toBe("degraded");
    expect(health.affected_adapters.sort()).toEqual(["host-a", "host-b"]);
    expect(health.banner_message).toContain("could not verify");
    expect(spy).toHaveBeenCalledWith(
      "[credential-health] audit_log read failed",
      expect.objectContaining({ tenant_id: "tenant-1", code: "42703" }),
    );
    spy.mockRestore();
  });
});

describe("getTenantCredentialHealth — tenant_host_configs read", () => {
  it("fails closed: a failed config read is logged and does not report healthy (#716)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.configsResult = { data: null, error: { code: "42P01", message: "relation missing" } };

    const health = await getTenantCredentialHealth("tenant-1");

    expect(health.status).toBe("degraded");
    expect(health.banner_message).toContain("could not verify");
    expect(mocks.gte).not.toHaveBeenCalled();
    expect(spy).toHaveBeenCalledWith(
      "[credential-health] tenant_host_configs read failed",
      expect.objectContaining({ tenant_id: "tenant-1", code: "42P01" }),
    );
    spy.mockRestore();
  });

  it("still reports healthy for a tenant that genuinely has no active adapters", async () => {
    mocks.configsResult = { data: [], error: null };
    const health = await getTenantCredentialHealth("tenant-1");
    expect(health).toEqual({ status: "healthy", affected_adapters: [] });
  });
});
