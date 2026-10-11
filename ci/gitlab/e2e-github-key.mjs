import { resolveProviderInputs } from "./owned-isolation-config.mjs";

try {
  if (process.argv.length !== 2 || process.env.CI_JOB_NAME !== "e2e_local"
    || process.env.CI_ENVIRONMENT_NAME !== "local-e2e") throw new Error();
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
  console.error("ERROR: e2e_local in local-e2e requires only ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64 containing one valid bounded PEM private key.");
  process.exitCode = 1;
}
