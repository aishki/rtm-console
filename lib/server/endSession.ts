import { SESSION_COOKIE, hashSession, looksLikeSession } from "./auth/sessions";
import { notifySessionFloor } from "./floor";
import { forgetSubscriptions } from "./push";
import { dropPrivateFloors } from "./runtime";
import type { Cookies } from "./session";
import { store } from "./store";

/**
 * End the session this browser holds, if any (signing out, or signing in over it): its own simulator and demo floor,
 * its desktop alerts and its streams. An open stream keeps the cookies it was opened with, so it is told even when the
 * session could not be deleted: the browser then reconnects with the cookies it has by now.
 */
export async function endBrowserSession(jar: Pick<Cookies, "get">): Promise<void> {
  const value = jar.get(SESSION_COOKIE)?.value;
  if (!looksLikeSession(value)) return;
  const sid = hashSession(value);
  dropPrivateFloors(sid);
  try {
    forgetSubscriptions(await store().deleteSession(sid));
  } catch (e) {
    console.error(`Could not delete an ended session: ${e instanceof Error ? e.message : "unknown error"}`);
  }
  notifySessionFloor(sid);
}
