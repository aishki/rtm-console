// The Node.js half of instrumentation.ts: check the settings, open the store, load the rules, then start the
// five-minute session purge (which also stops ended sessions' private floors) and every connected org's floor. On failure, print why and stop the process.
import { startAccessRefresh } from "./lib/server/auth/access";
import { forgetSubscriptions } from "./lib/server/push";
import { boot, scheduleSessionPurge, store } from "./lib/server/store";

try {
  await boot();
  // Admins and Senior Leaders from CGSONE: the first read waits at most 5 s; a failed read leaves only the fallback Admins.
  await startAccessRefresh();
  scheduleSessionPurge(forgetSubscriptions, async now => {
    // Imported on use, after boot(), for the reason below.
    const { sweepPrivateFloors } = await import("./lib/server/runtime");
    await sweepPrivateFloors(async sid => (await store().readSessionRow(sid, now)) !== null);
  });
} catch (e) {
  console.error(`\nRTM Console cannot start.\n${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
}

// Imported only now: the runtime registry reads the rules and counters boot() loaded. Every org starts at once;
// each loads its live roster in the background while the server takes requests.
void import("./lib/server/runtime")
  .then(({ startConnectedOrgs }) => startConnectedOrgs())
  .catch(err => console.error("Starting the org floors failed:", err));
