// The Node.js half of instrumentation.ts: check the settings, open the store, load the rules, then start the
// five-minute session purge. On failure, print why and stop the process.
import { forgetSubscriptions } from "./lib/server/push";
import { boot, scheduleSessionPurge } from "./lib/server/store";

try {
  await boot();
  scheduleSessionPurge(forgetSubscriptions);
} catch (e) {
  console.error(`\nRTM Console cannot start.\n${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
}
