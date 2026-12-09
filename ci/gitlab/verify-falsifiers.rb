#!/usr/bin/env ruby
# frozen_string_literal: true
require "tmpdir"
require "fileutils"
require "yaml"
require "json"
root = File.expand_path("../..", __dir__)
source = YAML.safe_load(File.read(File.join(root, ".gitlab-ci.yml")), aliases: true)
verifier = File.join(root, "ci/gitlab/verify.rb")
abort "ERROR: positive production contract failed" unless system("ruby", verifier)
mutations = {
  "unit disabled first match" => ->(ci) { ci["unit_tests"]["rules"] = [{ "when" => "never" }] + ci[".code_rules"]["rules"] },
  "unit agent-tree rule removed" => ->(ci) { ci["unit_tests"]["rules"].shift },
  "unit manual" => ->(ci) { ci["unit_tests"]["rules"] = [{ "when" => "manual" }] },
  "inherited allowed failure" => ->(ci) { ci[".code_rules"]["allow_failure"] = true },
  "rule allowed failure" => ->(ci) { ci[".code_rules"]["rules"][0]["allow_failure"] = true },
  "object allowed failure" => ->(ci) { ci["unit_tests"]["allow_failure"] = { "exit_codes" => [1, 137] } },
  "default early exit" => ->(ci) { ci["default"]["before_script"].unshift("exit 0") },
  "inherited before override" => ->(ci) { ci[".code_rules"]["before_script"] = ["exit 0"] },
  "mutable image" => ->(ci) { ci["default"]["image"] = "node:latest" },
  "foreign runner" => ->(ci) { ci["default"]["tags"] = ["shared"] },
  "build profile removed" => ->(ci) { ci["guards_build"].delete("tags") },
  "build profile uses default runner" => ->(ci) { ci["guards_build"]["tags"] = ci["default"]["tags"].dup },
  "build profile inherited by every job" => ->(ci) { ci["default"]["tags"] = ci["guards_build"]["tags"].dup },
  "build profile assigned to typecheck" => ->(ci) { ci["typecheck"]["tags"] = ci["guards_build"]["tags"].dup },
  "isolation dedicated profile removed" => ->(ci) { ci["database_isolation"].delete("tags") },
  "browser dedicated profile removed" => ->(ci) { ci["e2e_local"].delete("tags") },
  "isolation uses generic runner" => ->(ci) { ci["database_isolation"]["tags"] = ci["default"]["tags"].dup },
  "browser uses build runner" => ->(ci) { ci["e2e_local"]["tags"] = ci["guards_build"]["tags"].dup },
  "isolation profile assigned to typecheck" => ->(ci) { ci["typecheck"]["tags"] = ci["database_isolation"]["tags"].dup },
  "isolation service digest removed" => ->(ci) { ci["database_isolation"]["services"][0]["name"] = "docker:28.5.1-dind-rootless" },
  "browser service digest removed" => ->(ci) { ci["e2e_local"]["services"][0]["name"] = "docker:28.5.1-dind-rootless" },
  "build wrapper bypassed" => ->(ci) { ci["guards_build"]["script"].map! { |command| command == "ci/gitlab/run-workspace.sh build" ? "pnpm -r build" : command } },
  "build workspace filter added" => ->(ci) { ci["guards_build"]["script"].map! { |command| command == "ci/gitlab/run-workspace.sh build" ? "ci/gitlab/run-workspace.sh build --filter=@atc/rag" : command } },
  "build engine override added" => ->(ci) { ci["guards_build"]["script"].map! { |command| command == "ci/gitlab/run-workspace.sh build" ? "ci/gitlab/run-workspace.sh build --webpack" : command } },
  "artifact cache poisoning" => ->(ci) { ci["default"]["cache"]["paths"] << "ci-receipts/" },
  "cache cross branch" => ->(ci) { ci["default"]["cache"]["key"] = "shared" },
  "nightly lock removed" => ->(ci) { ci["nightly_full_test"].delete("resource_group") },
  "owned isolation launcher bypassed" => ->(ci) { ci["database_isolation"]["script"] = ["ci/gitlab/database-isolation.sh"] },
  "owned isolation service removed" => ->(ci) { ci["database_isolation"].delete("services") },
  "owned isolation daemon redirected" => ->(ci) { ci["database_isolation"]["variables"]["DOCKER_HOST"] = "unix:///var/run/docker.sock" },
  "owned isolation auth bypass supplied" => ->(ci) { ci["database_isolation"]["variables"]["TEST_AUTH_BYPASS_SECRET"] = "unreviewed" },
  "owned isolation allowed failure" => ->(ci) { ci["database_isolation"]["rules"][0]["allow_failure"] = true },
  "database secrets exposed to merge requests" => ->(ci) { ci["database_isolation"]["rules"] = [{ "if" => '$CI_PIPELINE_SOURCE == "merge_request_event"', "when" => "manual", "allow_failure" => false }] },
  "E2E GitHub credential exposed to merge requests" => ->(ci) { ci["e2e_local"]["rules"] = [{ "if" => '$CI_PIPELINE_SOURCE == "merge_request_event"', "when" => "manual", "allow_failure" => false }] },
  "scheduled secrets available on unprotected branch" => ->(ci) { ci["workflow"]["rules"][1]["if"] = '$CI_PIPELINE_SOURCE == "schedule" && $ATC_SCHEDULE_KIND =~ /^(nightly|contracts|dependencies|prod-drift|supabase-advisor)$/' },
  "manual secrets available on unprotected branch" => ->(ci) { ci["workflow"]["rules"][2]["if"] = '$CI_PIPELINE_SOURCE == "web" && $ATC_MANUAL_JOB =~ /^(create-release|inngest-sync|contracts|prod-drift|supabase-advisor|dependency-updates|dependency-controls-gap|dependency-ignore-adapter)$/' },
  "nightly split consumption" => ->(ci) { ci["nightly_full_test"]["needs"] = ["database_isolation"] },
  "nightly interruptible" => ->(ci) { ci["nightly_full_test"]["interruptible"] = true },
  "wrong secret scope" => ->(ci) { ci["nightly_full_test"]["environment"]["name"] = "production" },
  "stage inversion" => ->(ci) { ci["deploy_production"]["stage"] = "verify" },
  "automatic first production match" => ->(ci) { ci["deploy_production"]["rules"].unshift({ "when" => "on_success" }) },
  "production unknown var" => ->(ci) { ci["deploy_production"]["rules"].unshift({ "if" => '$UNREVIEWED == "yes"' }) },
  "production new literal" => ->(ci) { ci["deploy_production"]["rules"].unshift({ "if" => '$CI_COMMIT_BRANCH == "release/19.83.21"' }) },
  "unreachable manual selector" => ->(ci) { ci["create_release_branch"]["rules"].unshift({ "when" => "never" }) },
  "beta ignores pipeline source" => ->(ci) { ci["deploy_rag_beta"]["rules"][0]["if"] = '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH' },
  "triggered release pipeline on unprotected branch" => ->(ci) { ci["workflow"]["rules"].find { |rule| rule["if"]&.include?('"pipeline"') }["if"].sub!(' && $CI_COMMIT_REF_PROTECTED == "true"', "") },
  "triggered production without staging switch" => ->(ci) { ci["deploy_production"]["rules"].find { |rule| rule["if"]&.include?('"pipeline"') }["if"].sub!(' && $STAGING_PIPELINE_ENABLED == "true"', "") },
  "workflow unsupported source" => ->(ci) { ci["workflow"]["rules"].unshift({ "if" => '$CI_PIPELINE_SOURCE == "api"' }) },
  "workflow unknown condition" => ->(ci) { ci["workflow"]["rules"].unshift({ "if" => '$NEW_FLAG == "true"' }) },
  "optional safety dependency" => ->(ci) { ci["deploy_production"]["needs"][0] = { "job" => "guards_build", "optional" => true } },
  "missing safety dependency" => ->(ci) { ci["deploy_production"]["needs"].pop },
  "suppress inherited defaults" => ->(ci) { ci["unit_tests"]["inherit"] = false },
  "unreviewed remote include" => ->(ci) { ci["include"] = "https://example.invalid/ci.yml" },
  "unreviewed trigger job" => ->(ci) { ci["skip_gate"] = { "trigger" => "another/project" } }
}
source.each do |name, job|
  next if name.start_with?(".") || !job.is_a?(Hash) || !job["script"]
  ["echo", "exit", "false branch", "comment"].each do |kind|
    mutations["#{name} #{kind}"] = lambda do |ci|
      original = ci[name].fetch("script")
      ci[name]["script"] = case kind
      when "echo" then ["echo #{original.join(' ')}"]
      when "exit" then ["exit 0"] + original
      when "false branch" then ["if false; then\n#{original.join("\n")}\nfi"]
      when "comment" then original.map { |command| "# #{command}" }
      end
    end
  end
end
source.each do |name, job|
  next unless job.is_a?(Hash) && job["before_script"]
  mutations["#{name} metadata guard removed"] = ->(ci) { ci[name]["before_script"].shift }
end
rejected = 0
Dir.mktmpdir("atc-gitlab-falsifiers-") do |dir|
  mutations.each do |name, mutate|
    ci = Marshal.load(Marshal.dump(source))
    mutate.call(ci)
    candidate = File.join(dir, "candidate.yml")
    File.write(candidate, YAML.dump(ci))
    accepted = system("ruby", verifier, "--root", root, "--ci", candidate, out: File::NULL, err: File::NULL)
    abort "ERROR: validator accepted unsafe mutation: #{name}" if accepted
    rejected += 1
  end
  fixture = File.join(dir, "fixture")
  FileUtils.mkdir_p(File.join(fixture, "ci"))
  FileUtils.cp_r(File.join(root, "ci/gitlab"), File.join(fixture, "ci/gitlab"))
  FileUtils.mkdir_p(File.join(fixture, "scripts"))
  FileUtils.cp(File.join(root, "scripts/post-audit-comment.sh"), File.join(fixture, "scripts/post-audit-comment.sh"), preserve: true)
  %w[check-critical-rag-db.ts seed-tier2-test.ts record-contracts.ts].each { |name| FileUtils.cp(File.join(root, "scripts", name), File.join(fixture, "scripts", name)) }
  FileUtils.mkdir_p(File.join(fixture, ".github"))
  FileUtils.cp_r(File.join(root, ".github/workflows"), File.join(fixture, ".github/workflows"))
  FileUtils.cp_r(File.join(root, "ci/legacy-github-workflows"), File.join(fixture, "ci/legacy-github-workflows"))
  FileUtils.cp(File.join(root, ".gitlab-ci.yml"), File.join(fixture, ".gitlab-ci.yml"))
  %w[renovate.json .gitleaks.toml].each { |name| FileUtils.cp(File.join(root, name), File.join(fixture, name)) }
  JSON.parse(File.read(File.join(root, "ci/gitlab/pipeline-contract.json"))).fetch("helpers").each do |helper|
    name = helper.fetch("path")
    FileUtils.mkdir_p(File.dirname(File.join(fixture, name)))
    FileUtils.cp(File.join(root, name), File.join(fixture, name), preserve: true)
  end
  abort "ERROR: isolated positive contract failed" unless system("ruby", verifier, "--root", fixture)
  # A legacy workflow copied back under .github/workflows/ is one GitHub can register and run (#674).
  stray = File.join(fixture, ".github/workflows/deploy.yml")
  FileUtils.cp(File.join(fixture, "ci/legacy-github-workflows/deploy.yml"), stray)
  abort "ERROR: validator accepted a legacy workflow under .github/workflows/" if system("ruby", verifier, "--root", fixture, out: File::NULL, err: File::NULL)
  FileUtils.rm(stray)
  rejected += 1
  {
    "ci/gitlab/gitleaks-history.ignore" => [
      ->(bytes) { bytes.lines.reject.with_index { |line, index| index == 1 }.join },
      ->(bytes) { bytes + "apps/main/.env.example:generic-api-key:269\n" }
    ],
    "ci/gitlab/gitleaks-history-exceptions.json" => [->(bytes) { bytes.sub('"exception_count": 28', '"exception_count": 29') }]
  }.each do |name, edits|
    file = File.join(fixture, name)
    original = File.binread(file)
    edits.each do |edit|
      File.write(file, edit.call(original))
      accepted = system("ruby", verifier, "--root", fixture, out: File::NULL, err: File::NULL)
      abort "ERROR: validator accepted changed historical exception policy #{name}" if accepted
      File.binwrite(file, original)
      rejected += 1
    end
  end
  helpers = JSON.parse(File.read(File.join(root, "ci/gitlab/pipeline-contract.json"))).fetch("helpers")
  helpers.each do |helper|
    name = helper.fetch("path")
    next unless name.end_with?(".sh")
    file = File.join(fixture, name)
    original = File.binread(file)
    File.write(file, original.sub("set -euo pipefail", "exit 0\nset -euo pipefail"))
    accepted = system("ruby", verifier, "--root", fixture, out: File::NULL, err: File::NULL)
    abort "ERROR: validator accepted disabled helper #{name}" if accepted
    File.binwrite(file, original)
    rejected += 1
  end
end
puts "OK: actual verifier rejected #{rejected} pipeline/helper mutations covering commands, first-match rules, inheritance, unknown inputs, cache, locks, environments, stages and needs."
