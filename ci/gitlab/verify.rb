#!/usr/bin/env ruby
# frozen_string_literal: true
require "json"
require "optparse"
require "yaml"
options = { root: File.expand_path("../..", __dir__) }
OptionParser.new { |p| p.on("--root PATH") { |v| options[:root] = File.expand_path(v) }; p.on("--ci PATH") { |v| options[:ci] = File.expand_path(v) }; p.on("--map PATH") { |v| options[:map] = File.expand_path(v) } }.parse!
root = options[:root]
ci_path = options[:ci] || File.join(root, ".gitlab-ci.yml")
map_path = options[:map] || File.join(root, "ci/gitlab/migration-map.json")
errors = []
begin
  ci = YAML.safe_load(File.read(ci_path), aliases: true)
  map = JSON.parse(File.read(map_path))
rescue StandardError => e
  warn "ERROR: invalid migration input: #{e.message}"
  exit 1
end
expected = Dir.glob(File.join(root, ".github/workflows/*.yml")).map { |p| ".github/workflows/#{File.basename(p)}" }.sort
mapped = map.fetch("workflows", []).map { |e| e["source"] }.sort
errors << "migration map must cover the 17 source workflows exactly" unless expected.length == 17 && mapped == expected
count = map.fetch("workflows", []).sum { |e| e.fetch("source_jobs", []).length }
errors << "migration map must account for all 31 source jobs (found #{count})" unless count == 31
reserved = %w[workflow stages default variables include image services cache before_script after_script]
jobs = ci.keys.reject { |k| reserved.include?(k) || k.start_with?(".") }
map.fetch("workflows", []).each do |entry|
  entry.fetch("gitlab_jobs", []).each { |job| errors << "mapped GitLab job #{job} does not exist" unless jobs.include?(job) }
  next unless %w[blocked partial].include?(entry["status"])
  errors << "#{entry['status']} workflow #{entry['source']} needs a reason" if entry["reason"].to_s.empty?
  errors << "#{entry['status']} workflow #{entry['source']} needs a falsifier" if entry["falsifier"].to_s.empty?
end
tags = ci.dig("default", "tags") || []
%w[atc owned linux].each { |tag| errors << "owned runner tag #{tag} is missing" unless tags.include?(tag) }
errors << "full Git history is required" unless ci.dig("variables", "GIT_DEPTH") == "0"
%w[guards_build typecheck lint unit_tests secret_scan cve_scan contract_tests gitlab_migration_validation semgrep_source_analysis].each do |name|
  job = ci[name]
  errors << "automatic quality job #{name} is missing" unless job.is_a?(Hash)
  errors << "automatic quality job #{name} may not allow failure" if job.is_a?(Hash) && job["allow_failure"] == true
end
unit = ci["unit_tests"] || {}
unit_script = Array(unit["script"]).join("\n")
errors << "unit_tests must execute the real full test suite" unless unit_script.lines.any? { |l| l.strip == "pnpm test" }
errors << "unit_tests must execute GitLab consumer provenance tests" unless unit_script.include?("gitlab-ci-provenance.test.ts")
unit_rules = unit["rules"] || ci.dig(unit["extends"], "rules") || []
errors << "unit_tests must have active MR/default/release rules" if unit_rules.empty? || unit_rules.all? { |r| r["when"] == "never" }
validation = Array(ci.dig("gitlab_migration_validation", "script")).join(" ")
errors << "CI must invoke verify.rb" unless validation.include?("ruby ci/gitlab/verify.rb")
errors << "CI must invoke semantic falsifiers" unless validation.include?("verify-falsifiers.rb")
database = ci["database_isolation"] || {}; nightly = ci["nightly_full_test"] || {}; staging = ci["deploy_staging"] || {}
[[database, "database_isolation"], [nightly, "nightly_full_test"], [staging, "deploy_staging"]].each { |job, name| errors << "#{name} must not be interruptible" unless job["interruptible"] == false }
errors << "nightly must hold the shared DB lock" unless nightly["resource_group"] == "atc-shared-test-db"
errors << "nightly must prepare and consume the DB in one job" unless Array(nightly["script"]).include?("ci/gitlab/database-isolation.sh nightly") && !nightly.key?("needs")
errors << "staging must share the DB mutation lock" unless staging["resource_group"] == "atc-shared-test-db"
expected_environments = {
  "database_isolation" => "isolation-tests", "nightly_full_test" => "nightly-tests",
  "deploy_rag_beta" => "beta/atc-rag", "deploy_staging" => "staging",
  "deploy_production" => "production", "inngest_sync" => "production",
  "contract_canary" => "monitoring/contracts", "prod_drift" => "monitoring/prod-drift",
  "supabase_advisor" => "monitoring/supabase-advisor",
  "dependency_updates" => "dependency-maintenance", "create_release_branch" => "release-automation"
}
expected_environments.each { |job, env| errors << "#{job} must use environment scope #{env}" unless ci.dig(job, "environment", "name") == env }
db_script = File.read(File.join(root, "ci/gitlab/database-isolation.sh"))
errors << "main reset must bind confirmation and target" unless db_script.include?('CONFIRM_TEST_DB_RESET=true RESET_TARGET_DB_URL="$SUPABASE_TEST_DB_URL"') && db_script.include?("pnpm db:reset:ci -- --target=main")
errors << "RAG reset must bind confirmation and target" unless db_script.include?('CONFIRM_TEST_DB_RESET=true RESET_TARGET_DB_URL="$SUPABASE_RAG_TEST_DB_URL"') && db_script.include?("pnpm db:reset:ci -- --target=rag")
errors << "nightly must export both activation URLs" unless db_script.include?('export SUPABASE_DB_URL="$SUPABASE_TEST_DB_URL"') && db_script.include?('export SUPABASE_RAG_DB_URL="$SUPABASE_RAG_TEST_DB_URL"')
errors << "test isolation must never reference a production DB variable" if db_script.match?(/(?:SUPABASE_)?PROD(?:UCTION)?_DB_URL/)
e2e_script = File.read(File.join(root, "ci/gitlab/e2e-local.sh"))
errors << "E2E must wait for the Docker API, not only TCP" unless e2e_script.include?("ci/gitlab/wait-docker-api.sh")
errors << "ARM64 E2E must invoke the reviewed amd64 PostgREST through QEMU" unless e2e_script.include?("aarch64|arm64") && e2e_script.include?("qemu-x86_64")
errors << "E2E service image must require a sha256 digest" unless e2e_script.include?("*@sha256:*")
errors << "PostgREST download must verify its checksum" unless e2e_script.include?("sha256sum --check --strict")
errors << "E2E must execute Playwright" unless e2e_script.include?("playwright test")
errors << "E2E must publish Postgres on the dind service interface" unless e2e_script.include?("-p 5432:5432") && e2e_script.include?("PGHOST=docker")
production = ci["deploy_production"] || {}; prod_rules = production.fetch("rules", [])
errors << "production deployment must be in production stage" unless production["stage"] == "production"
errors << "production deployment must be manual and release-only" unless prod_rules.any? { |r| r["when"] == "manual" && r["if"].to_s.include?("release\\/") }
errors << "production deployment must use production environment" unless production.dig("environment", "name") == "production"
errors << "production deployment must serialize" if production["resource_group"].to_s.empty?
errors << "production deployment must not be interruptible" unless production["interruptible"] == false
prod_needs = production.fetch("needs", []).map { |n| n.is_a?(Hash) ? n["job"] : n }
%w[database_isolation deploy_staging secret_scan cve_scan contract_tests semgrep_source_analysis gitlab_migration_validation].each { |need| errors << "production deployment must directly need #{need}" unless prod_needs.include?(need) }
stage_needs = staging.fetch("needs", []).map { |n| n.is_a?(Hash) ? n["job"] : n }
errors << "staging must require database isolation" unless stage_needs.include?("database_isolation")
%w[e2e_local database_isolation].each do |name|
  whens = ci.fetch(name, {}).fetch("rules", []).map { |r| r["when"] }
  errors << "expensive job #{name} needs a manual path" unless whens.include?("manual")
end
%w[dependency_controls_gap dependency_ignore_signal_blocked].each do |name|
  errors << "#{name} must fail through blocked-control.sh" unless Array(ci.dig(name, "script")).join(" ").include?("blocked-control.sh")
end
semgrep = Array(ci.dig("semgrep_source_analysis", "script")).join(" ")
errors << "Semgrep must scan source fail closed" unless semgrep.include?("semgrep scan --strict --error") && semgrep.include?("ci/gitlab/semgrep.yml")
renovate = Array(ci.dig("dependency_updates", "script")).join(" ")
errors << "dependency producer must run project-scoped Renovate" unless renovate.include?("renovate@") && renovate.include?("--platform=gitlab") && renovate.include?('$CI_PROJECT_PATH')
required = %w[bootstrap.sh require-vars.sh verify-revision.sh blocked-control.sh audit-diff-hash.sh verify-audit-markers.sh database-isolation.sh e2e-local.sh wait-docker-api.sh test-docker-api-ready.sh check-pg-restore.sh test-pg-restore-filter.sh test-semgrep-fail-closed.sh deploy-rag-beta.sh deploy-staging.sh deploy-production.sh create-release-branch.sh inngest-sync.sh]
required.each do |name|
  path = File.join(root, "ci/gitlab", name)
  errors << "required helper #{name} is missing" unless File.file?(path)
  errors << "required helper #{name} is not executable" unless File.executable?(path)
end
production_script = File.read(File.join(root, "ci/gitlab/deploy-production.sh"))
%w[supabase vercel check-production-version.sh api.inngest.com /releases auto_merge=true].each { |needle| errors << "production seam is missing #{needle}" unless production_script.include?(needle) }
if errors.any? then errors.each { |e| warn "ERROR: #{e}" }; exit 1 end
puts "OK: 17 workflows / 31 jobs mapped; executable GitLab semantics hold."
