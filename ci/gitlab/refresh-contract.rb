#!/usr/bin/env ruby
# frozen_string_literal: true
require "json"
require "yaml"
require "digest"
abort "Use --accept-reviewed-contract only after reviewing every changed contract row." unless ARGV == ["--accept-reviewed-contract"]
root = File.expand_path("../..", __dir__)
# lib/is-main-module.mjs decides whether each pinned guard's main block runs at
# all (#563). Unpinned, an edit to it could make every guard exit 0 having run
# nothing without changing one pinned byte — the defect class this contract exists
# to surface.
guard_paths = %w[check-policy-snapshot.ts check-migration-collision.ts check-memory-decision-collision.ts check-migration-ledger.ts lib/ci-comparison-base.ts lib/is-main-module.mjs].map { |name| File.join(root, "scripts", name) }
helpers = (guard_paths + Dir.glob(File.join(__dir__, "*.sh")) + Dir.glob(File.join(__dir__, "*.mjs")) + [File.join(root, "scripts/post-audit-comment.sh"), File.join(root, "scripts/check-critical-rag-db.ts"), File.join(root, "scripts/seed-tier2-test.ts"), File.join(root, "scripts/record-contracts.ts"), File.join(root, "apps/main/src/app/api/health/route.ts"), File.join(root, "apps/main/src/lib/env.ts"), File.join(root, "apps/main/test/unit/health/route.test.ts"), File.join(root, "tests/security/cross-tenant-probe.test.ts"), File.join(root, "ci/gitlab/semgrep.yml"), File.join(root, "ci/gitlab/gitleaks.toml"), File.join(root, "ci/gitlab/gitleaks-history.ignore"), File.join(root, "ci/gitlab/gitleaks-history-exceptions.json"), File.join(root, "renovate.json"), File.join(root, ".gitleaks.toml")]).sort
contract = {
  "rationale" => "Finite reviewed GitLab contract. Rule expressions, order, inheritance, commands, helper bytes, image, cache, variables, environments, stages and needs are closed. Every change requires independent review; candidate input never regenerates this contract.",
  "migration_map" => JSON.parse(File.read(File.join(__dir__, "migration-map.json"))),
  "pipeline" => YAML.safe_load(File.read(File.join(root, ".gitlab-ci.yml")), aliases: true),
  "helpers" => helpers.map { |path| { "sha256" => Digest::SHA256.file(path).hexdigest, "path" => path.delete_prefix(root + "/") } }
}
File.write(File.join(__dir__, "pipeline-contract.json"), JSON.pretty_generate(contract) + "\n")
puts "Updated reviewed pipeline and #{helpers.length} helper SHA-256 records; independently review the complete diff."
