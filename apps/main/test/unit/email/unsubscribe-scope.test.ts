// #719 / §23.6 — what an unsubscribe click stops. Each sender's link goes through
// the real handler; the rows it writes are then read by the real sendEmail.
// Transactional mail is must-send: no unsubscribe row stops it, but hard-bounce
// and complaint rows still do.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const rows: Array<{ tenant_id: string; email_address: string; reason: string }> = [];

vi.mock("@/lib/db/service-role-client", () => ({
  createServiceRoleClient: () => ({
    from: () => ({
      upsert: async (row: { tenant_id: string; email_address: string; reason: string }) => {
        rows.push(row);
        return { data: null, error: null };
      },
    }),
  }),
}));

const PAST_SUPPRESSION = "PAST_SUPPRESSION_CHECK";

// Answers the suppression read from `rows`; throws on any other table so a send
// that gets past the suppression check is observable as "not suppressed".
function fakeDb() {
  return {
    from(table: string) {
      if (table !== "email_suppressions") throw new Error(`${PAST_SUPPRESSION}:${table}`);
      const f: Record<string, unknown> = {};
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (c: string, v: unknown) => {
          f[c] = v;
          return chain;
        },
        in: (_c: string, v: string[]) => {
          f["reasons"] = v;
          return chain;
        },
        or: () => chain,
        limit: () => chain,
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve({
            data: rows
              .filter(
                (r) =>
                  r.tenant_id === f["tenant_id"] &&
                  r.email_address === f["email_address"] &&
                  (f["reasons"] as string[]).includes(r.reason),
              )
              .map((r) => ({ reason: r.reason })),
            error: null,
          }).then(res, rej),
      };
      return chain;
    },
  } as never;
}

const TENANT = "11111111-1111-1111-1111-111111111111";
const EMAIL = "person@example.com";

async function sendUnder(category: string): Promise<"suppressed" | "not-suppressed"> {
  const { sendEmail } = await import("@/lib/email/send");
  try {
    const r = await sendEmail({
      db: fakeDb(),
      tenant: { id: TENANT, legal_name: "T", email_send_pattern: "platform_resend" },
      to: EMAIL,
      subject: "s",
      template_id: "t",
      category: category as never,
      html: "<p/>",
    });
    return r.status === "suppressed" ? "suppressed" : "not-suppressed";
  } catch (e) {
    if ((e as Error).message.startsWith(PAST_SUPPRESSION)) return "not-suppressed";
    throw e;
  }
}

async function click(signedCategory: string): Promise<void> {
  const { buildUnsubscribeUrl } = await import("@/lib/email/unsubscribe-url");
  const { GET } = await import("@/app/api/email/unsubscribe/route");
  const link = await buildUnsubscribeUrl({
    baseUrl: "https://app.example.com",
    email: EMAIL,
    tenantId: TENANT,
    category: signedCategory,
  });
  expect((await GET(new Request(link))).status).toBe(302);
}

// [sender, category its link signs, category the mail is actually sent under]
const SENDERS: Array<[string, string, string]> = [
  ["task reminder", "task_reminder", "transactional"],
  ["abuse-state notice", "transactional", "transactional"],
  ["quote expiry", "transactional", "transactional"],
  ["pre-cruise", "pre_cruise", "pre_cruise"],
  ["group invitation / reminder", "group_invitation", "group_invitation"],
  ["concierge message", "concierge_message", "concierge"],
  ["compliance nightly", "marketing", "marketing"],
];

describe("what an unsubscribe click stops (§23.6)", () => {
  beforeAll(() => {
    process.env.INVITATION_TOKEN_HMAC_KEY = "scope-key-0123456789abcdef0123456789";
  });
  beforeEach(() => {
    rows.length = 0;
  });

  for (const [label, signed, sendCategory] of SENDERS) {
    it(`${label}: transactional mail still goes out after the click`, async () => {
      await click(signed);
      expect(rows.length).toBe(1);
      expect(await sendUnder("transactional")).toBe("not-suppressed");
    });

    it(`${label}: a non-transactional category is still stopped`, async () => {
      await click(signed);
      expect(await sendUnder("marketing")).toBe("suppressed");
      if (sendCategory !== "transactional") {
        expect(await sendUnder(sendCategory)).toBe("suppressed");
      }
    });
  }

  it("hard-bounce and complaint rows still block transactional mail", async () => {
    for (const reason of ["hard_bounce", "complaint"]) {
      rows.length = 0;
      rows.push({ tenant_id: TENANT, email_address: EMAIL, reason });
      expect(await sendUnder("transactional"), reason).toBe("suppressed");
    }
  });

  it("an unsubscribe_all row on another tenant's address does not leak", async () => {
    rows.push({ tenant_id: "other", email_address: EMAIL, reason: "unsubscribe_all" });
    expect(await sendUnder("marketing")).toBe("not-suppressed");
  });
});
