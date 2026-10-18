import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { exitCodeFor, formatProfile, summarize } from "../../../scripts/verify-load-profile.mjs";

const script = fileURLToPath(new URL("../../../scripts/verify-load-profile.mjs", import.meta.url));

const sample = (elapsed: number, load: number) => ({ elapsed, load });

describe("summarize", () => {
  it("reports the peak and when it happened, not just the endpoints", () => {
    // A verify that starts and ends idle but is starved in the middle is the case
    // a reader most needs to see; start and end load alone would report it as quiet.
    const stats = summarize([sample(0, 2), sample(60, 31), sample(120, 3)], 10);

    expect(stats.peak).toBe(31);
    expect(stats.peakAt).toBe(60);
    expect(stats.peakRatio).toBeCloseTo(3.1);
  });

  it("buckets the timeline so a timeout can be placed against the load at its moment", () => {
    const stats = summarize(
      [sample(0, 1), sample(30, 4), sample(60, 20), sample(90, 25), sample(120, 2)],
      10,
    );

    expect(stats.buckets).toEqual([4, 25, 2]);
  });

  it("counts saturation against the core count rather than a fixed number", () => {
    const samples = [sample(0, 5), sample(10, 11), sample(20, 12), sample(30, 13)];

    expect(summarize(samples, 10).overCores).toBe(0.75);
    expect(summarize(samples, 16).overCores).toBe(0);
  });

  it("survives a run short enough to hold a single sample", () => {
    const stats = summarize([sample(0, 7)], 10);

    expect(stats.peak).toBe(7);
    expect(stats.median).toBe(7);
    expect(stats.p95).toBe(7);
    expect(stats.buckets).toEqual([7]);
  });
});

describe("formatProfile", () => {
  it("names the failing exit and the load beside it in one block", () => {
    const profile = formatProfile(summarize([sample(0, 3), sample(60, 28.4)], 10), 120, 1);

    expect(profile).toContain("10 cores · elapsed 120s · exit 1");
    expect(profile).toContain("peak 28.40 at t=60s");
    expect(profile).toContain("peak 2.84x cores");
  });
});

describe("exitCodeFor", () => {
  it("distinguishes an interrupted verify from one that failed on its merits", () => {
    // Both arrive as a non-zero exit; only 128+signum tells a caller which happened,
    // which is the difference between "re-run it" and "look at the code".
    expect(exitCodeFor(null, "SIGINT")).toBe(130);
    expect(exitCodeFor(null, "SIGTERM")).toBe(143);
    expect(exitCodeFor(1, null)).toBe(1);
  });

  it("fails rather than reporting success when the child reports neither", () => {
    expect(exitCodeFor(null, null)).toBe(1);
  });
});

describe("the wrapper", () => {
  it("propagates the wrapped command's exit code and still prints the profile", () => {
    const result = spawnSync(process.execPath, [script, "sh", "-c", "exit 3"], {
      encoding: "utf8",
      timeout: 30_000,
    });

    expect(result.status).toBe(3);
    expect(result.stdout).toContain("verify load profile");
    expect(result.stdout).toContain("exit 3");
  });

  it("refuses to run with no command rather than reporting a load profile for nothing", () => {
    const result = spawnSync(process.execPath, [script], { encoding: "utf8", timeout: 30_000 });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage:");
  });

  it("names an unrunnable command instead of dying on an unhandled error event", () => {
    const result = spawnSync(process.execPath, [script, "atc-no-such-command"], {
      encoding: "utf8",
      timeout: 30_000,
    });

    expect(result.status).toBe(127);
    expect(result.stderr).toContain("could not run atc-no-such-command");
    expect(result.stderr).not.toContain("ERR_UNHANDLED");
  });
});
