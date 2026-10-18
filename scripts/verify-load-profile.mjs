#!/usr/bin/env node

// Runs the verify chain and prints the host load it ran under (#586). This host
// also runs the GitLab runners and other repos' verifies, so a starved process
// and a real defect render identically. The load is context for that judgement,
// not a verdict on it — a loaded run can still pass, and a quiet one can still
// hide a defect. Without it recorded, the only evidence is a full re-run.

import { spawn } from "node:child_process";
import os from "node:os";
import { pathToFileURL } from "node:url";

const SAMPLE_MS = 10_000;
const BUCKET_S = 60;

export function summarize(samples, cores) {
  const loads = samples.map((s) => s.load).sort((a, b) => a - b);
  const peak = samples.reduce((a, b) => (b.load > a.load ? b : a));
  const buckets = [];
  for (const s of samples) {
    const i = Math.floor(s.elapsed / BUCKET_S);
    buckets[i] = Math.max(buckets[i] ?? 0, s.load);
  }
  return {
    cores,
    samples: samples.length,
    start: samples[0].load,
    peak: peak.load,
    peakAt: peak.elapsed,
    peakRatio: peak.load / cores,
    median: loads[Math.floor(loads.length / 2)],
    p95: loads[Math.min(loads.length - 1, Math.ceil(loads.length * 0.95) - 1)],
    overCores: samples.filter((s) => s.load > cores).length / samples.length,
    buckets: Array.from(buckets, (b) => b ?? 0),
  };
}

// `signal` wins over `code`: a killed child reports code null, and 128+signum is
// the shell convention the caller already reads (130 for SIGINT).
export function exitCodeFor(code, signal) {
  if (signal) return 128 + (os.constants.signals[signal] ?? 0);
  return code ?? 1;
}

export function formatProfile(stats, elapsed, exitCode) {
  const n = (v) => v.toFixed(2);
  return [
    "── verify load profile (#586) ──",
    `host: ${stats.cores} cores · elapsed ${Math.round(elapsed)}s · exit ${exitCode}`,
    `1-min load: start ${n(stats.start)} · peak ${n(stats.peak)} at t=${Math.round(stats.peakAt)}s` +
      ` · median ${n(stats.median)} · p95 ${n(stats.p95)}`,
    `peak ${n(stats.peakRatio)}x cores · ${Math.round(stats.overCores * 100)}% of ${stats.samples}` +
      " samples above 1.00x",
    `peak load per ${BUCKET_S}s: ${stats.buckets.map((b) => b.toFixed(1)).join(" ")}`,
    "The 1-minute average lags, so read a bucket as the load around that minute," +
      " not at an instant. Context for judging a failure here, not a verdict on it.",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2);
  if (!command) {
    console.error("usage: verify-load-profile.mjs <command> [args...]");
    process.exit(2);
  }

  const cores = os.availableParallelism();
  const started = Date.now();
  const samples = [];
  const sample = () => samples.push({ elapsed: (Date.now() - started) / 1000, load: os.loadavg()[0] });

  sample();
  console.log(`verify starting: 1-min load ${samples[0].load.toFixed(2)} on ${cores} cores`);
  const timer = setInterval(sample, SAMPLE_MS);
  timer.unref();

  const child = spawn(command, args, { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => child.kill(signal));
  }

  child.on("error", (error) => {
    clearInterval(timer);
    console.error(`could not run ${command}: ${error.message}`);
    process.exitCode = 127;
  });

  child.on("exit", (code, signal) => {
    clearInterval(timer);
    sample();
    const elapsed = (Date.now() - started) / 1000;
    console.log(formatProfile(summarize(samples, cores), elapsed, signal ?? code ?? 1));
    process.exitCode = exitCodeFor(code, signal);
  });
}
