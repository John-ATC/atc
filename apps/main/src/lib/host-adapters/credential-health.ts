// §13.5.4 — Credential health check for the tenant-facing degraded-mode banner.
//
// Returns the status of all host adapter credentials for a tenant.
// Used by the dashboard banner to show: "Your credentials cannot be loaded."
//
// Health is determined by:
//   - credential_status = 'rejected' | 'expired' | 'revoked' → degraded
//   - audit_log entry with action='credential.decryption_failed' in the
//     last 24 hours → degraded (even if status row still says 'active')

import "server-only";

import { createServiceRoleClient } from "@/lib/db/service-role-client";

export interface CredentialHealth {
  status: "healthy" | "degraded";
  affected_adapters: string[];
  banner_message?: string;
}

const RECENT_DECRYPTION_FAILURE_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function getTenantCredentialHealth(
  tenant_id: string,
): Promise<CredentialHealth> {
  const db = createServiceRoleClient();

  const { data, error } = await db
    .from("tenant_host_configs")
    .select("adapter_id, credential_status")
    .eq("tenant_id", tenant_id)
    .eq("is_active", true);

  // Fail closed: an unreadable config table must not read as "no adapters".
  // We cannot tell which adapters exist, so the list is empty but the status is not healthy.
  if (error) {
    console.error("[credential-health] tenant_host_configs read failed", {
      tenant_id,
      code: error.code,
      message: error.message,
    });
    return {
      status: "degraded",
      affected_adapters: [],
      banner_message:
        "We could not verify your host adapter credentials right now. " +
        "Bookings may be affected until this is resolved.",
    };
  }

  if (!data || data.length === 0) {
    return { status: "healthy", affected_adapters: [] };
  }

  type ConfigRow = { adapter_id: string; credential_status: string };
  const degradedStatuses = new Set(["rejected", "expired", "revoked"]);
  const statusAffected = new Set(
    (data as ConfigRow[])
      .filter((r) => degradedStatuses.has(r.credential_status))
      .map((r) => r.adapter_id),
  );

  const since = new Date(Date.now() - RECENT_DECRYPTION_FAILURE_WINDOW_MS).toISOString();
  const { data: auditRows, error: auditError } = await db
    .from("audit_log")
    .select("changes")
    .eq("tenant_id", tenant_id)
    .eq("action", "credential.decryption_failed")
    .gte("occurred_at", since);

  // Fail closed: an unreadable audit_log must not read as "no decryption
  // failures". We cannot tell which adapters failed, so flag every active one.
  if (auditError) {
    console.error("[credential-health] audit_log read failed", {
      tenant_id,
      code: auditError.code,
      message: auditError.message,
    });
    return {
      status: "degraded",
      affected_adapters: Array.from(new Set((data as ConfigRow[]).map((r) => r.adapter_id))),
      banner_message:
        "We could not verify your host adapter credentials right now. " +
        "Bookings may be affected until this is resolved.",
    };
  }

  for (const row of (auditRows ?? []) as Array<{ changes: { adapter_id?: string } | null }>) {
    const adapter_id = row.changes?.adapter_id;
    if (typeof adapter_id === "string") statusAffected.add(adapter_id);
  }

  if (statusAffected.size === 0) {
    return { status: "healthy", affected_adapters: [] };
  }

  return {
    status: "degraded",
    affected_adapters: Array.from(statusAffected),
    banner_message:
      `Your host adapter credentials cannot be loaded. ` +
      `Please re-enter them in Settings to resume bookings.`,
  };
}
