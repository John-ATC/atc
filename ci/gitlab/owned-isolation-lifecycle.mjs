import { rmSync } from "node:fs";

/** Only exact names with this invocation's label are eligible for removal. */
export function removeOwnedDockerResources(resources, run, docker) {
  let okay = true;
  for (const container of [...resources.containers].reverse()) {
    try {
      const label = docker(["inspect", "--format", '{{index .Config.Labels "atc.owned-isolation"}}', container]).trim();
      if (label !== run) { okay = false; continue; }
      docker(["rm", "--force", "--volumes", container]);
    } catch {
      try { if (docker(["ps", "--all", "--quiet", "--filter", `name=^/${container}$`]).trim()) okay = false; }
      catch { okay = false; }
    }
  }
  for (const [kind, created] of [["network", resources.network], ["volume", resources.volume]]) {
    if (!created) continue;
    try {
      const label = docker([kind, "inspect", "--format", '{{index .Labels "atc.owned-isolation"}}', run]).trim();
      if (label !== run) { okay = false; continue; }
      docker([kind, "rm", run]);
    } catch { okay = false; }
  }
  if (resources.containers.length) {
    try { if (docker(["ps", "--all", "--quiet", "--filter", `label=atc.owned-isolation=${run}`]).trim()) okay = false; }
    catch { okay = false; }
  }
  return okay;
}

export function retainOwnedReceipt(successful, cleaned, filename) {
  const accepted = successful === true && cleaned === true;
  if (!accepted) rmSync(filename, { force: true });
  return accepted;
}
