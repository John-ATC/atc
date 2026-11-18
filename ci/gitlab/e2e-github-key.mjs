import { resolveProviderInputs } from "./owned-isolation-config.mjs";

try {
  const branch = process.env.CI_COMMIT_BRANCH || "";
  const release = /^release\/[0-9]+\.[0-9]+\.[0-9]+$/.test(branch);
  // A release pipeline may be triggered (source "pipeline") by create_release_branch (#652).
  const trustedRun = process.env.CI_PIPELINE_SOURCE === "push" ? branch === process.env.CI_DEFAULT_BRANCH || release
    : process.env.CI_PIPELINE_SOURCE === "pipeline" && release;
  if (process.argv.length !== 2 || process.env.CI_JOB_NAME !== "e2e_local"
    || process.env.CI_ENVIRONMENT_NAME !== "local-e2e"
    || process.env.CI_COMMIT_REF_PROTECTED !== "true"
    || !process.env.CI_DEFAULT_BRANCH
    || !trustedRun) throw new Error();
  const unsupported = ["GITHUB_APP_PRIVATE_KEY", "ATC_E2E_GITHUB_APP_PRIVATE_KEY",
    "ATC_E2E_GITHUB_APP_PRIVATE_KEY_FILE", "ATC_OWNED_GITHUB_APP_PRIVATE_KEY_FILE",
    "ATC_OWNED_GITHUB_APP_PRIVATE_KEY_B64"];
  if (unsupported.some(name => Object.hasOwn(process.env, name))) throw new Error();
  const { GITHUB_APP_PRIVATE_KEY: key } = resolveProviderInputs({
    ATC_OWNED_GITHUB_APP_PRIVATE_KEY_B64: process.env.ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64,
  });
  // Reject multiple keys, preambles and trailing payloads accepted by OpenSSL.
  if (!/^-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END \1-----\r?\n?$/.test(key)) throw new Error();
  process.stdout.write(key);
} catch {
  console.error("ERROR: e2e_local requires a protected default/release push and one valid bounded PEM private key.");
  process.exitCode = 1;
}
