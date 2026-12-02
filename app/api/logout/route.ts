import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { sessionCookieOptions } from "@/lib/server/auth/cookie";
import { SESSION_COOKIE, hashSession, looksLikeSession } from "@/lib/server/auth/sessions";
import { forgetSubscriptions } from "@/lib/server/push";
import { dropPrivateFloors } from "@/lib/server/runtime";
import { VIEW_COOKIE } from "@/lib/server/session";
import { store } from "@/lib/server/store";

/** Sign out: end this browser's session, stop its own simulator and demo floor, and clear its cookies. Always 200, signed in or not. */
export async function POST(req: Request) {
  const jar = await cookies();
  const value = jar.get(SESSION_COOKIE)?.value;
  if (looksLikeSession(value)) {
    const sid = hashSession(value);
    dropPrivateFloors(sid);
    try {
      forgetSubscriptions(await store().deleteSession(sid));
    } catch (e) {
      console.error(`Sign-out could not delete the session: ${e instanceof Error ? e.message : "unknown error"}`);
    }
  }
  // Cleared with the attributes it was set with.
  jar.set(SESSION_COOKIE, "", { ...sessionCookieOptions(env().APP_ENV, req), maxAge: 0 });
  jar.delete(VIEW_COOKIE);
  return Response.json({ ok: true });
}
