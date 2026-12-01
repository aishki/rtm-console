// The Node.js half of instrumentation.ts: check the settings, open the store, load the rules, then start the
// five-minute session purge and every connected org's floor. On failure, print why and stop the process.
import { forgetSubscriptions } from "./lib/server/push";
import { boot, scheduleSessionPurge } from "./lib/server/store";

try {
  await boot();
  scheduleSessionPurge(forgetSubscriptions);
} catch (e) {
  console.error(`\nRTM Console cannot start.\n${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
}

// Imported only now: the runtime registry reads the rules and counters boot() loaded. Not awaited: the orgs
// start one after another over minutes while the server takes requests.
void import("./lib/server/runtime")
  .then(({ startConnectedOrgs }) => startConnectedOrgs())
  .catch(err => console.error("Starting the org floors failed:", err));
