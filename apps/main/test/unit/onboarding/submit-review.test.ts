// §15.10 — POST /api/onboarding/submit-review
//
// Tests verify WHY behavior matters:
// - The stage transition is validated BEFORE review_decision is written. A tenant that is
//   not at the stage before review must not be left marked "pending" (it would sit in the
//   platform review queue while its onboarding stage says it never got there).
// - An invalid transition is a caller-state problem → 409, with no tenants write and no
//   tenant.submitted_for_review event.
// - Any other state-machine failure stays a 500, and still writes nothing.
// - A failed review_decision write must not announce a submission that was not recorded.

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  progressTo: vi.fn(),
  update: vi.fn(),
  updateEq: vi.fn(),
  stageEq: vi.fn(),
  updateResult: vi.fn(),
  select: vi.fn(),
  from: vi.fn(),
  inngestSend: vi.fn(),
}));

vi.mock("@/lib/auth/assert-permission", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/assert-permission")>(
    "@/lib/auth/assert-permission",
  );
  return { ...actual, assertPermission: vi.fn(async () => ({ ctx: { tenant_id: "t1" } })) };
});

// The real error class is kept: the route tells an invalid transition apart by instanceof.
vi.mock("@/lib/onboarding/state-machine", async () => {
  const actual = await vi.importActual<typeof import("@/lib/onboarding/state-machine")>(
    "@/lib/onboarding/state-machine",
  );
  return { ...actual, progressTo: h.progressTo };
});

vi.mock("@/lib/db/tenant-client", () => ({
  tenantClient: () => ({
    from: (table: string) => {
      h.from(table);
      return {
        update: (values: unknown) => {
          h.update(values);
          return {
            eq: (col: string, val: unknown) => {
              h.updateEq(col, val);
              return {
                eq: (col2: string, val2: unknown) => {
                  h.stageEq(col2, val2);
                  return {
                    select: (cols: string) => {
                      h.select(cols);
                      return h.updateResult();
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  }),
}));

vi.mock("@/inngest/client", () => ({ inngest: { send: h.inngestSend } }));

import { POST } from "@/app/api/onboarding/submit-review/route";
import { InvalidStageTransitionError } from "@/lib/onboarding/state-machine";

function postRequest() {
  return new Request("https://lisa-travel.ai-travelconcierge.com/api/onboarding/submit-review", {
    method: "POST",
  });
}

describe("POST /api/onboarding/submit-review §15.10", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.progressTo.mockResolvedValue(undefined);
    h.updateResult.mockResolvedValue({ data: [{ id: "t1" }], error: null });
    h.inngestSend.mockResolvedValue(undefined);
  });

  it("valid transition: advances the stage, then marks the tenant pending review and emits the event", async () => {
    const res = await POST(postRequest());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, stage: "review_submitted" });
    expect(h.progressTo).toHaveBeenCalledWith("t1", "review_submitted");
    expect(h.from).toHaveBeenCalledWith("tenants");
    expect(h.update).toHaveBeenCalledWith({ review_decision: "pending" });
    expect(h.updateEq).toHaveBeenCalledWith("id", "t1");
    // The write is limited to a tenant that is at the review stage right now.
    expect(h.stageEq).toHaveBeenCalledWith("onboarding_stage", "review_submitted");
    expect(h.select).toHaveBeenCalledWith("id");
    expect(h.inngestSend).toHaveBeenCalledWith({
      name: "tenant.submitted_for_review",
      data: { tenant_id: "t1" },
    });
    // The order is the rule: nothing is written until the transition has been accepted.
    expect(h.progressTo.mock.invocationCallOrder[0]!).toBeLessThan(
      h.update.mock.invocationCallOrder[0]!,
    );
  });

  it("invalid transition: 409 invalid_stage_transition, no tenants update, no event", async () => {
    h.progressTo.mockRejectedValue(new InvalidStageTransitionError("tier_select", "review_submitted"));

    const res = await POST(postRequest());

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "invalid_stage_transition" });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.inngestSend).not.toHaveBeenCalled();
  });

  it("any other state-machine failure: 500 (not mislabelled as a 409), no tenants update, no event", async () => {
    h.progressTo.mockRejectedValue(new Error("progressTo: tenant lookup failed"));

    const res = await POST(postRequest());

    expect(res.status).toBe(500);
    expect(h.update).not.toHaveBeenCalled();
    expect(h.inngestSend).not.toHaveBeenCalled();
  });

  it("review_decision write fails: 500 and no event (a submission that was not recorded is not announced)", async () => {
    h.updateResult.mockResolvedValue({ data: null, error: { message: "connection timeout" } });

    const res = await POST(postRequest());

    expect(res.status).toBe(500);
    expect(h.inngestSend).not.toHaveBeenCalled();
  });

  it("tenant already past review: progressTo returns quietly, the guarded update matches zero rows → 409 and no event", async () => {
    // WHY: progressTo is a no-op for a tenant at or beyond review; without the stage guard the
    // route would reset review_decision to "pending" and re-announce a submission that already happened.
    h.updateResult.mockResolvedValue({ data: [], error: null });

    const res = await POST(postRequest());

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "invalid_stage_transition" });
    expect(h.inngestSend).not.toHaveBeenCalled();
  });
});
