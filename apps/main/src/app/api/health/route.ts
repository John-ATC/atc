import { NextResponse } from "next/server";
import { ownedHealth } from "../../../../../../ci/gitlab/owned-isolation-provenance.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request?: Request) {
  const receipt = process.env["ATC_OWNED_RUNTIME_RECEIPT"];
  if (receipt !== undefined) {
    try {
      return NextResponse.json(ownedHealth(
        receipt, request?.headers.get("x-atc-isolation-challenge") ?? "", process.cwd(),
      ));
    } catch {
      return NextResponse.json({ status: "unverified", service: "main", commitSource: "owned-ci" }, { status: 503 });
    }
  }
  const vercelCommit = process.env["VERCEL_GIT_COMMIT_SHA"];
  const gitCommit = process.env["GIT_COMMIT_SHA"];

  return NextResponse.json({
    status: "ok",
    service: "main",
    // Vercel populates VERCEL_GIT_COMMIT_SHA at build+runtime; GIT_COMMIT_SHA is
    // never set in prod, so reading it alone always yielded "unknown" (#542).
    commit: vercelCommit !== undefined
      ? vercelCommit.trim() || "unknown"
      : gitCommit?.trim() || "unknown",
    commitSource: vercelCommit !== undefined
      ? "vercel"
      : gitCommit !== undefined
        ? "git"
        : "unknown",
  });
}
