# frozen_string_literal: true
module ATCContract
  CORE = %w[guards_build typecheck lint unit_tests secret_scan cve_scan contract_tests gitlab_migration_validation semgrep_source_analysis].freeze
  # On a merge request the heavy core is gated on a code path changing (.code_change_rules).
  # secret_scan is not: a document can leak a secret, so it runs on every MR.
  CORE_CODE_GATED = (CORE - %w[secret_scan]).freeze
  # Which change dimension each `changes:` rule keys off. Anything else with a `changes:`
  # rule is part of the code allowlist.
  CHANGE_KEY = { "deploy_rag_beta" => :rag_changes, "dependency_review" => :dependency_changes,
                 "memory_guard" => :memory_changes }.freeze
  WEB = { "create-release" => "create_release_branch", "inngest-sync" => "inngest_sync", "contracts" => "contract_canary", "prod-drift" => "prod_drift", "supabase-advisor" => "supabase_advisor", "dependency-updates" => "dependency_updates", "dependency-controls-gap" => "dependency_controls_gap", "dependency-ignore-adapter" => "dependency_ignore_signal_blocked" }.freeze
  SCHEDULE = { "nightly" => "nightly_full_test", "contracts" => "contract_canary", "dependencies" => "dependency_updates", "prod-drift" => "prod_drift", "supabase-advisor" => "supabase_advisor" }.freeze
  # unit_tests alone also runs when an agent tree changes (#601). Those trees stay "code" for the
  # audit markers (D-395) but only unit_tests can find a defect in them (D-397), so they leave the
  # shared allowlist and ride a rule of their own, which this model keys off a separate dimension.
  AGENT_TREE_PATHS = %w[.claude/**/* .codex/**/* .agents/**/*].freeze
  RESERVED = %w[workflow stages default variables].freeze

  def self.condition(expression, context)
    expression.split(" && ").all? do |atom|
      case atom
      when '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'
        context[:branch] == context[:default]
      when '$CI_COMMIT_BRANCH =~ /^release\/[0-9]+\.[0-9]+\.[0-9]+$/'
        context[:branch].match?(%r{\Arelease/[0-9]+\.[0-9]+\.[0-9]+\z})
      when '$ATC_SCHEDULE_KIND =~ /^(nightly|contracts|dependencies|prod-drift|supabase-advisor)$/'
        SCHEDULE.key?(context[:schedule])
      when '$ATC_MANUAL_JOB =~ /^(create-release|inngest-sync|contracts|prod-drift|supabase-advisor|dependency-updates|dependency-controls-gap|dependency-ignore-adapter)$/'
        WEB.key?(context[:web])
      else
        match = atom.match(/\A\$(CI_PIPELINE_SOURCE|ATC_SCHEDULE_KIND|ATC_MANUAL_JOB|STAGING_PIPELINE_ENABLED|CI_COMMIT_REF_PROTECTED) == "([a-z_-]+)"\z/)
        raise "unreviewed rule expression #{atom}" unless match
        key, allowed = case match[1]
        when "CI_PIPELINE_SOURCE" then [:source, %w[merge_request_event push web schedule pipeline]]
        when "ATC_SCHEDULE_KIND" then [:schedule, SCHEDULE.keys]
        when "ATC_MANUAL_JOB" then [:web, WEB.keys]
        when "STAGING_PIPELINE_ENABLED" then [:staging, ["true"]]
        when "CI_COMMIT_REF_PROTECTED" then [:protected_ref, ["true"]]
        end
        raise "unreviewed rule literal #{match[2]}" unless allowed.include?(match[2])
        context[key] == match[2]
      end
    end
  end

  def self.resolve(ci, name)
    job = ci.fetch(name)
    parent = job["extends"] ? ci.fetch(job.fetch("extends")) : {}
    ci.fetch("default").merge(parent).merge(job)
  end

  def self.change_key(rule, name)
    paths = rule["changes"].is_a?(Hash) ? rule["changes"]["paths"] : nil
    return CHANGE_KEY.fetch(name, :code_changes) unless paths == AGENT_TREE_PATHS
    raise "agent-tree changes rule outside unit_tests: #{name}" unless name == "unit_tests"
    :agent_changes
  end

  def self.select(rules, context, name)
    rules.each do |rule|
      next if rule["if"] && !condition(rule["if"], context)
      if rule["changes"]
        next unless context[change_key(rule, name)]
      end
      return rule["when"] || "on_success"
    end
    "never"
  end

  def self.check_partitions(ci)
    jobs = ci.keys.reject { |name| RESERVED.include?(name) || name.start_with?(".") }
    effective = jobs.to_h { |name| [name, resolve(ci, name)] }
    # Each accepted condition is equality against a finite literal set or the one
    # complete release regex. Unknown strings share the explicit OTHER partition.
    sources = %w[merge_request_event push web schedule api trigger pipeline parent_pipeline chat external external_pull_request_event ondemand_dast_scan ondemand_dast_validation security_orchestration_policy OTHER]
    branches = ["dev", "main", "feature/work", "release/1.2.3", "release/987.654.321", "release/no", "release/1.2.3-extra", ""]
    count = 0
    sources.product(branches, WEB.keys + ["", "OTHER"], SCHEDULE.keys + ["", "OTHER"], ["true", "false", ""], ["true", "false", ""], [false, true], [false, true], [false, true], [false, true], [false, true]).each do |source, branch, web, schedule, staging, protected_ref, rag, dependencies, code_ch, memory_ch, agent_ch|
      c = { source: source, branch: branch, default: "dev", web: web, schedule: schedule, staging: staging, protected_ref: protected_ref, rag_changes: rag, dependency_changes: dependencies, code_changes: code_ch, memory_changes: memory_ch, agent_changes: agent_ch }
      release = branch.match?(%r{\Arelease/[0-9]+\.[0-9]+\.[0-9]+\z})
      # A release pipeline is pushed by hand, or triggered by create_release_branch, whose
      # job-token push starts none (#652). Only a protected branch admits the triggered kind.
      release_run = release && (source == "push" || (source == "pipeline" && protected_ref == "true"))
      code = source == "merge_request_event" || (source == "push" && branch == "dev") || release_run
      expected = {}
      if code
        if source == "merge_request_event"
          # Always on an MR: a document can leak a secret, the audit gate decides its own
          # exemption, and the classification guard polices the very rules below it.
          expected["secret_scan"] = "on_success"
          expected["audit_marker_gate"] = "on_success"
          expected["classification_guard"] = "on_success"
          CORE_CODE_GATED.each { |name| expected[name] = "on_success" } if code_ch
          expected["unit_tests"] = "on_success" if agent_ch
          expected["memory_guard"] = "on_success" if memory_ch
        else
          # Push pipelines on dev and release/* stay unfiltered: `changes:` compares against
          # the previous commit there, and those pipelines gate deploys.
          CORE.each { |name| expected[name] = "on_success" }
        end
        expected["dependency_review"] = "on_success" if source == "merge_request_event" && dependencies
        if protected_ref == "true" && ((source == "push" && branch == "dev") || release_run)
          %w[database_isolation e2e_local].each { |name| expected[name] = "manual" }
        end
        expected["test_database_drift"] = "on_success" if source == "push" && branch == "dev" && protected_ref == "true"
        expected["deploy_rag_beta"] = "manual" if source == "push" && branch == "dev" && protected_ref == "true" && rag
        if release_run && staging == "true" && protected_ref == "true"
          %w[deploy_staging deploy_production].each { |name| expected[name] = "manual" }
          expected["release_merge_back"] = "on_success"
        end
      elsif source == "web" && WEB.key?(web) && branch == "dev" && protected_ref == "true"
        expected[WEB.fetch(web)] = "on_success"
      elsif source == "schedule" && SCHEDULE.key?(schedule) && branch == "dev" && protected_ref == "true"
        expected[SCHEDULE.fetch(schedule)] = "on_success"
      end
      workflow = select(ci.fetch("workflow").fetch("rules"), c, "workflow") != "never"
      raise "workflow admission mismatch #{c}" unless workflow == !expected.empty?
      actual = {}
      if workflow
        effective.each do |name, job|
          selected = select(job.fetch("rules"), c, name)
          actual[name] = selected unless selected == "never"
        end
      end
      raise "effective jobs mismatch #{c}: #{actual} != #{expected}" unless actual == expected
      actual.each_key do |name|
        job = effective.fetch(name)
        raise "allowed failure for #{name}" if job["allow_failure"] && job["allow_failure"] != false
        Array(job["needs"]).each do |need|
          need_name = need.is_a?(Hash) ? need.fetch("job") : need
          raise "missing mandatory need #{name}->#{need_name} #{c}" unless actual.key?(need_name)
          raise "optional safety gate #{name}->#{need_name}" if need.is_a?(Hash) && need["optional"]
          raise "stage inversion #{name}->#{need_name}" unless ci.fetch("stages").index(effective.fetch(need_name).fetch("stage")) <= ci.fetch("stages").index(job.fetch("stage"))
        end
      end
      count += 1
    end
    count
  end
end
