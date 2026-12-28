// Runs every browser e2e flow in sequence (landing site, phone companion, then desktop flows).
// The landing test serves `landing/` statically; each app script starts its own throwaway engine on a random port.
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const scripts = ["landing.e2e.mjs", "phone.e2e.mjs", "desktop.e2e.mjs"];
let failed = false;
for (const script of scripts) {
  console.log(`\n=== tests/e2e/${script} ===`);
  const res = spawnSync(process.execPath, [join(import.meta.dirname, script)], { stdio: "inherit" });
  if (res.status !== 0) {
    failed = true;
    console.error(`FAILED: ${script} (exit ${res.status ?? "signal"})`);
  }
}
process.exit(failed ? 1 : 0);
