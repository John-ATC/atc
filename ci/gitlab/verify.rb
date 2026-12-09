#!/usr/bin/env ruby
# frozen_string_literal: true
require "json"
require "optparse"
require "yaml"
require "digest"
require_relative "contract-model"
options = { root: File.expand_path("../..", __dir__) }
OptionParser.new do |p|
  p.on("--root PATH") { |v| options[:root] = File.expand_path(v) }
  p.on("--ci PATH") { |v| options[:ci] = File.expand_path(v) }
  p.on("--map PATH") { |v| options[:map] = File.expand_path(v) }
end.parse!
root = options[:root]
begin
  ci = YAML.safe_load(File.read(options[:ci] || File.join(root, ".gitlab-ci.yml")), aliases: true)
  contract = JSON.parse(File.read(File.join(root, "ci/gitlab/pipeline-contract.json")))
  # Compare the complete structure before interpreting it. Unsupported GitLab
  # syntax and shell constructs cannot silently become an unmodelled branch.
  expected = contract.fetch("pipeline")
  unless ci == expected
    changed = (ci.keys | expected.keys).select { |key| ci[key] != expected[key] }
    raise "unreviewed pipeline contract change: #{changed.join(', ')}"
  end
  contract.fetch("helpers").each do |helper|
    name = helper.fetch("path")
    hash = helper.fetch("sha256")
    path = File.join(root, name)
    raise "helper #{name} differs from its reviewed executable contract" unless File.file?(path) && Digest::SHA256.file(path).hexdigest == hash
    raise "helper #{name} is not executable" if name.end_with?(".sh") && !File.executable?(path)
  end
  map = JSON.parse(File.read(options[:map] || File.join(root, "ci/gitlab/migration-map.json")))
  raise "unreviewed migration-map contract change" unless map == contract.fetch("migration_map")
  # The pre-2026-10 workflows were moved out of .github/workflows/ (#674) so GitHub can never
  # register or run them; they stay here as the migration record this map describes.
  source = Dir.glob(File.join(root, "ci/legacy-github-workflows/*.yml")).map { |p| "ci/legacy-github-workflows/#{File.basename(p)}" }.sort
  stray = Dir.glob(File.join(root, ".github/workflows/*.yml")).map { |p| File.basename(p) }.sort
  raise "*.yml under .github/workflows/, where GitHub would run it (live workflows use .yaml): #{stray.join(', ')}" unless stray.empty?
  mapped = map.fetch("workflows").map { |entry| entry.fetch("source") }.sort
  raise "migration map must preserve all 17 source workflows" unless source.length == 17 && mapped == source
  raise "migration map must preserve all 31 source jobs" unless map.fetch("workflows").sum { |e| e.fetch("source_jobs").length } == 31
  map.fetch("workflows").each do |entry|
    entry.fetch("gitlab_jobs").each { |name| raise "missing mapped job #{name}" unless ci[name].is_a?(Hash) }
    next unless %w[blocked partial].include?(entry["status"])
    %w[reason falsifier].each { |key| raise "missing #{key} for #{entry['source']}" if entry[key].to_s.empty? }
  end
  count = ATCContract.check_partitions(ci)
  puts "OK: reviewed executable contract; #{count} event/branch/selector/change partitions; 17 workflows / 31 source jobs."
rescue StandardError => e
  warn "ERROR: #{e.message}"
  exit 1
end
