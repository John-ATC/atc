#!/usr/bin/env ruby
# frozen_string_literal: true
require "tmpdir"
require "yaml"
root = File.expand_path("../..", __dir__)
source = YAML.safe_load(File.read(File.join(root, ".gitlab-ci.yml")), aliases: true)
mutations = {
  "unit echo" => ->(ci) { ci["unit_tests"]["script"] = ["echo ok"] },
  "unit disabled" => ->(ci) { ci["unit_tests"]["rules"] = [{ "when" => "never" }] },
  "unit allowed failure" => ->(ci) { ci["unit_tests"]["allow_failure"] = true },
  "production wrong stage" => ->(ci) { ci["deploy_production"]["stage"] = "verify" },
  "production branch rule removed" => ->(ci) { ci["deploy_production"]["rules"] = [{ "when" => "manual" }] },
  "nightly split lock" => ->(ci) { ci["nightly_full_test"]["needs"] = [{ "job" => "database_isolation" }]; ci["nightly_full_test"]["script"] = ["pnpm test"] }
}
Dir.mktmpdir("atc-gitlab-falsifiers-") do |dir|
  mutations.each do |name, mutate|
    copy = Marshal.load(Marshal.dump(source)); mutate.call(copy)
    path = File.join(dir, "#{name.tr(' ', '-')}.yml"); File.write(path, YAML.dump(copy))
    ok = system("ruby", File.join(root, "ci/gitlab/verify.rb"), "--root", root, "--ci", path, out: File::NULL, err: File::NULL)
    abort "ERROR: validator accepted unsafe mutation: #{name}" if ok
  end
end
puts "OK: validator rejected six unsafe semantic mutations."
