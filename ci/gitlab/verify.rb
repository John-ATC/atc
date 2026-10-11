#!/usr/bin/env ruby
# frozen_string_literal: true

require "json"
require "optparse"
require "yaml"

options = { root: File.expand_path("../..", __dir__) }
OptionParser.new do |parser|
  parser.on("--root PATH") { |value| options[:root] = File.expand_path(value) }
  parser.on("--ci PATH") { |value| options[:ci] = File.expand_path(value) }
  parser.on("--map PATH") { |value| options[:map] = File.expand_path(value) }
end.parse!

root = options[:root]
ci_path = options[:ci] || File.join(root, ".gitlab-ci.yml")
map_path = options[:map] || File.join(root, "ci/gitlab/migration-map.json")
errors = []

begin
  ci = YAML.safe_load(File.read(ci_path), aliases: true)
rescue StandardError => e
  warn "ERROR: invalid GitLab YAML: #{e.message}"
  exit 1
end

begin
  map = JSON.parse(File.read(map_path))
rescue StandardError => e
  warn "ERROR: invalid migration map: #{e.message}"
  exit 1
end

expected_workflows = Dir.glob(File.join(root, ".github/workflows/*.yml")).map do |path|
  ".github/workflows/#{File.basename(path)}"
end.sort
mapped_workflows = map.fetch("workflows", []).map { |entry| entry["source"] }.sort
errors << "migration map must cover the 17 source workflows exactly" unless expected_workflows.length == 17 && mapped_workflows == expected_workflows

job_count = map.fetch("workflows", []).sum { |entry| entry.fetch("source_jobs", []).length }
errors << "migration map must account for all 31 source jobs (found #{job_count})" unless job_count == 31

reserved = %w[workflow stages default variables include image services cache before_script after_script]
jobs = ci.keys.reject { |key| reserved.include?(key) || key.start_with?(".") }
map.fetch("workflows", []).each do |entry|
  entry.fetch("gitlab_jobs", []).each do |job|
    errors << "mapped GitLab job #{job} does not exist" unless jobs.include?(job)
  end
  next unless entry["status"] == "blocked"

  errors << "blocked workflow #{entry['source']} needs a reason" if entry["reason"].to_s.empty?
  errors << "blocked workflow #{entry['source']} needs a falsifier" if entry["falsifier"].to_s.empty?
end

tags = ci.dig("default", "tags") || []
%w[atc owned linux shell].each { |tag| errors << "owned runner tag #{tag} is missing" unless tags.include?(tag) }
errors << "full Git history is required" unless ci.dig("variables", "GIT_DEPTH") == "0"

automatic = %w[guards_build typecheck lint unit_tests secret_scan cve_scan contract_tests]
automatic.each do |name|
  job = ci[name]
  errors << "automatic quality job #{name} is missing" unless job.is_a?(Hash)
end

production = ci["deploy_production"] || {}
prod_rules = production.fetch("rules", []).map { |rule| rule["when"] }
errors << "production deployment must be manual" unless prod_rules.include?("manual")
errors << "production deployment must use the production environment" unless production.dig("environment", "name") == "production"
errors << "production deployment must serialize through a resource group" if production["resource_group"].to_s.empty?
errors << "production deployment must not be interruptible" unless production["interruptible"] == false
prod_needs = production.fetch("needs", []).map { |need| need.is_a?(Hash) ? need["job"] : need }
%w[database_isolation deploy_staging secret_scan cve_scan contract_tests].each do |need|
  errors << "production deployment must directly need #{need}" unless prod_needs.include?(need)
end

staging = ci["deploy_staging"] || {}
stage_needs = staging.fetch("needs", []).map { |need| need.is_a?(Hash) ? need["job"] : need }
errors << "staging must require database isolation" unless stage_needs.include?("database_isolation")

%w[e2e_local database_isolation].each do |name|
  whens = ci.fetch(name, {}).fetch("rules", []).map { |rule| rule["when"] }
  errors << "expensive job #{name} needs a manual path" unless whens.include?("manual")
end

blocked_jobs = %w[codeql_adapter_blocked dependency_automation_blocked dependency_ignore_signal_blocked]
blocked_jobs.each do |name|
  script = Array(ci.dig(name, "script")).join(" ")
  errors << "#{name} must fail through blocked-control.sh" unless script.include?("blocked-control.sh")
end

required_scripts = %w[
  bootstrap.sh require-vars.sh verify-revision.sh blocked-control.sh audit-diff-hash.sh
  verify-audit-markers.sh database-isolation.sh e2e-local.sh deploy-rag-beta.sh
  deploy-staging.sh deploy-production.sh create-release-branch.sh inngest-sync.sh
]
required_scripts.each do |name|
  path = File.join(root, "ci/gitlab", name)
  errors << "required helper #{name} is missing" unless File.file?(path)
  errors << "required helper #{name} is not executable" unless File.executable?(path)
end

e2e = File.read(File.join(root, "ci/gitlab/e2e-local.sh"))
errors << "E2E service image must require a sha256 digest" unless e2e.include?("*@sha256:*")
errors << "PostgREST download must verify its checksum" unless e2e.include?("sha256sum --check --strict")
errors << "E2E port must execute Playwright" unless e2e.include?("playwright test")

production_script = File.read(File.join(root, "ci/gitlab/deploy-production.sh"))
%w[supabase vercel check-production-version.sh api.inngest.com /releases auto_merge=true].each do |needle|
  errors << "production seam is missing #{needle}" unless production_script.include?(needle)
end

if errors.any?
  errors.each { |error| warn "ERROR: #{error}" }
  exit 1
end

puts "OK: 17 workflows / 31 jobs mapped; GitLab pipeline invariants hold."
