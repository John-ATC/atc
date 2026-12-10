// #1745 — getUsersWithImminentBookings (dob-estimate-reprompt-eligible.ts)
// used to fetch every matching bookings row in a single .select(), which
// PostgREST's ~1000-row db-max-rows cap silently truncates regardless of any
// requested .limit(). A user whose imminent booking fell past that cap would
// wrongly stay eligible for a DOB re-prompt the §20.5 submit gate already
// covers. This proves the query now pages with .range() so a user on the
// SECOND page is still recognized as having an imminent booking and skipped.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  updateCalls: [] as string[],
  // bookings rows served per .range() page, in insertion order.
  bookingPages: [] as Array<Array<{ user_id: string | null }>>,
  order: vi.fn(),
  // messages rows served per .range() page; each carries the embedded
  // conversation, because messages itself has no user_id column.
  messagePages: [] as Array<Array<{ id: string; conversations: unknown }>>,
  messageSelect: [] as string[],
  messageFilters: [] as Array<[string, string]>,
  messageError: null as { message: string } | null,
}));

vi.mock("@/inngest/client", () => ({
  inngest: { createFunction: (_cfg: unknown, handler: unknown) => handler },
}));

vi.mock("@/lib/memory/dob", () => ({
  isEstimatedDOBOverdue: () => true,
  imminentBookingWindowMs: () => 60 * 24 * 60 * 60 * 1000, // 60 days
}));

vi.mock("@/lib/db/service-role-client", () => ({
  createServiceRoleClient: () => {
    let bookingPageIndex = 0;
    let messagePageIndex = 0;
    return {
      from(table: string) {
        if (table === "customer_memories") {
          return {
            select: () => ({
              eq: () => ({
                not: async () => ({
                  data: [
                    {
                      id: "cm-1",
                      user_id: "user-past-cap",
                      tenant_id: "t-1",
                      family_composition: [{ date_of_birth_is_estimated: true }],
                      awaiting_dob_reprompt: false,
                    },
                  ],
                  error: null,
                }),
              }),
            }),
            update: () => ({
              eq: () => ({
                eq: async () => {
                  mocks.updateCalls.push("cm-1");
                  return { error: null };
                },
              }),
            }),
          };
        }
        if (table === "messages") {
          const chain = {
            eq: (col: string) => (mocks.messageFilters.push(["eq", col]), chain),
            gte: (col: string) => (mocks.messageFilters.push(["gte", col]), chain),
            not: (col: string) => (mocks.messageFilters.push(["not", col]), chain),
            order: (col: string) => (mocks.messageFilters.push(["order", col]), chain),
            range: () => {
              const page = mocks.messagePages[messagePageIndex] ?? [];
              messagePageIndex += 1;
              return Promise.resolve({
                data: mocks.messageError ? null : page,
                error: mocks.messageError,
              });
            },
          };
          return {
            select: (cols: string) => {
              mocks.messageSelect.push(cols);
              return chain;
            },
          };
        }
        // bookings — paginated imminent-booking scan.
        const chain = {
          gte: () => chain,
          lte: () => chain,
          not: () => chain,
          order: (...args: unknown[]) => {
            mocks.order(...args);
            return chain;
          },
          range: () => {
            const page = mocks.bookingPages[bookingPageIndex] ?? [];
            bookingPageIndex += 1;
            return Promise.resolve({ data: page, error: null });
          },
        };
        return { select: () => chain };
      },
    };
  },
}));

import { dobEstimateRepromptEligible } from "@/inngest/dob-estimate-reprompt-eligible";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateCalls = [];
  mocks.bookingPages = [];
  mocks.messagePages = [[{ id: "m-1", conversations: { user_id: "user-past-cap" } }]];
  mocks.messageSelect = [];
  mocks.messageFilters = [];
  mocks.messageError = null;
});

describe("dob-estimate-reprompt-eligible — imminent-bookings scan survives >1000 rows (#1745)", () => {
  it("recognizes an imminent booking on the SECOND .range() page and skips that user's reprompt flag", async () => {
    const PAGE = 1000;
    // Page 1: 1000 unrelated bookings. Page 2: the booking for the user under
    // test — old code returning only page 1 would miss it and wrongly flag
    // the user for reprompt despite an imminent booking.
    const page1 = Array.from({ length: PAGE }, (_, i) => ({ user_id: `filler-${i}` }));
    const page2 = [{ user_id: "user-past-cap" }];
    mocks.bookingPages = [page1, page2];

    const result = await (dobEstimateRepromptEligible as unknown as () => Promise<{
      status: string;
      flagged: number;
      skipped_imminent: number;
    }>)();

    expect(result.skipped_imminent).toBe(1);
    expect(result.flagged).toBe(0);
    expect(mocks.updateCalls).toHaveLength(0);
    // #1765 — every page must request a stable sort, or LIMIT/OFFSET paging
    // over concurrently-inserted rows can skip or double-count across pages.
    expect(mocks.order).toHaveBeenCalledWith("id", { ascending: true });
  });
});

// messages has no user_id column (ownership is conversations.user_id), so the
// activity scan used to raise 42703, return an empty set, and never flag anyone.
describe("dob-estimate-reprompt-eligible — active-user scan reads through conversations", () => {
  const run = () =>
    (dobEstimateRepromptEligible as unknown as () => Promise<{
      status: string;
      flagged: number;
    }>)();

  it("selects and filters the user via the conversations embed, never a bare messages.user_id", async () => {
    await run();
    expect(mocks.messageSelect).toEqual(["id, conversations!inner(user_id)"]);
    expect(mocks.messageFilters).toContainEqual(["not", "conversations.user_id"]);
    expect(mocks.messageFilters).not.toContainEqual(["not", "user_id"]);
  });

  it("flags a user whose activity arrives as an embedded object", async () => {
    expect((await run()).flagged).toBe(1);
    expect(mocks.updateCalls).toEqual(["cm-1"]);
  });

  it("also accepts the embed as a one-element array", async () => {
    mocks.messagePages = [[{ id: "m-1", conversations: [{ user_id: "user-past-cap" }] }]];
    expect((await run()).flagged).toBe(1);
  });

  it("does not flag a user with no recent user message", async () => {
    mocks.messagePages = [[{ id: "m-2", conversations: { user_id: "someone-else" } }]];
    expect((await run()).flagged).toBe(0);
  });

  it("pages past 1000 messages so a user on the second page still counts as active", async () => {
    const filler = Array.from({ length: 1000 }, (_, i) => ({
      id: `m-${i}`,
      conversations: { user_id: `filler-${i}` },
    }));
    mocks.messagePages = [
      filler,
      [{ id: "m-last", conversations: { user_id: "user-past-cap" } }],
    ];
    expect((await run()).flagged).toBe(1);
  });

  it("flags nobody when the activity read fails (fail closed)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.messageError = { message: "boom" };
    expect((await run()).flagged).toBe(0);
    spy.mockRestore();
  });
});
