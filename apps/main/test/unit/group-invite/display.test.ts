import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { avatarInitials, firstNameOnly, daysUntil, formatSailDate, routeSummary } from "@/components/group-invite/display";
import type { RosterEntry, ItineraryStop } from "@/components/group-invite/types";

function entry(overrides: Partial<RosterEntry>): RosterEntry {
  return { id: "r-1", displayName: "Jenna R.", anonymous: false, avatarColor: "ocean-blue", status: "booked", ...overrides };
}

describe("avatarInitials", () => {
  it("derives two letters from a named entry", () => {
    expect(avatarInitials(entry({ displayName: "Jenna R." }))).toBe("JR");
  });

  it("never derives initials from an anonymous entry's underlying name", () => {
    expect(avatarInitials(entry({ anonymous: true, displayName: "Anonymous" }))).toBe("?");
  });
});

describe("firstNameOnly", () => {
  it("takes the first word for the social-proof sentence", () => {
    expect(firstNameOnly("Jenna R.")).toBe("Jenna");
  });
});

describe("daysUntil", () => {
  it("never returns negative — a past sail date floors at 0", () => {
    const past = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    expect(daysUntil(past)).toBe(0);
  });

  it("counts forward for a future sail date", () => {
    // Sailing dates are date-only strings counted from the viewer's local calendar date, so build
    // one from the local date: an instant's UTC date is a day ahead every evening west of UTC (#708).
    const now = new Date();
    const future = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + 30)).toISOString().slice(0, 10);
    expect(daysUntil(future)).toBe(30);
  });
});

describe("daysUntil — #441: date-only string under a negative-UTC-offset timezone", () => {
  const originalTz = process.env.TZ;

  beforeEach(() => {
    process.env.TZ = "Pacific/Honolulu"; // UTC-10, no DST
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env.TZ = originalTz;
  });

  it("counts calendar days in the evening, when UTC has already rolled to the next day", () => {
    vi.setSystemTime(new Date("2026-07-06T08:00:00Z")); // Jul 5 22:00 in Honolulu
    expect(daysUntil("2026-07-06")).toBe(1);
  });

  it("returns 0 on the sail day itself", () => {
    vi.setSystemTime(new Date("2026-07-06T20:00:00Z")); // Jul 6 10:00 in Honolulu
    expect(daysUntil("2026-07-06")).toBe(0);
  });

  it("counts whole days forward", () => {
    vi.setSystemTime(new Date("2026-06-06T12:00:00Z")); // Jun 6 02:00 in Honolulu
    expect(daysUntil("2026-07-06")).toBe(30);
  });
});

describe("formatSailDate — #1808: date-only string under a negative-UTC-offset timezone", () => {
  const originalTz = process.env.TZ;

  beforeEach(() => {
    process.env.TZ = "Pacific/Honolulu"; // UTC-10, no DST
  });

  afterEach(() => {
    process.env.TZ = originalTz;
  });

  it("renders the same calendar date as stored, not the day before", () => {
    expect(formatSailDate("2026-07-06")).toBe("July 6, 2026");
  });
});

describe("routeSummary", () => {
  const stops: ItineraryStop[] = [
    { dayLabel: "Day 1", portName: "Seattle, WA", arrival: null, departure: null, isSeaDay: false },
    { dayLabel: "Day 2", portName: "Inside Passage", arrival: null, departure: null, isSeaDay: true },
    { dayLabel: "Day 3", portName: "Juneau, AK", arrival: null, departure: null, isSeaDay: false },
    { dayLabel: "Day 4", portName: "Seattle, WA", arrival: null, departure: null, isSeaDay: false },
  ];

  it("joins departure port + subsequent non-sea-day stops with an arrow", () => {
    expect(routeSummary("Seattle, WA", stops)).toBe("Seattle, WA → Juneau, AK → Seattle, WA");
  });

  it("skips sea days entirely — no port to name", () => {
    expect(routeSummary("Seattle, WA", stops)).not.toContain("Inside Passage");
  });

  it("returns null when there's no itinerary (legacy free-text group) — omit, don't fabricate", () => {
    expect(routeSummary("Seattle, WA", null)).toBeNull();
  });
});
