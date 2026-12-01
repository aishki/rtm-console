import { cookies } from "next/headers";
import { SESSION_COOKIE, hashSession, looksLikeSession } from "@/lib/server/auth/sessions";
import { VIEW_COOKIE } from "@/lib/server/session";
import { store } from "@/lib/server/store";

/** Sign out: end this browser's session and clear its cookies. Always 200, signed in or not. */
export async function POST() {
  const jar = await cookies();
  const value = jar.get(SESSION_COOKIE)?.value;
  if (looksLikeSession(value)) {
    try {
      // TODO(push): drop the returned push endpoints from the in-memory map too (forgetSubscriptions).
      await store().deleteSession(hashSession(value));
    } catch (e) {
      console.error(`Sign-out could not delete the session: ${e instanceof Error ? e.message : "unknown error"}`);
    }
  }
  jar.delete(SESSION_COOKIE);
  jar.delete(VIEW_COOKIE);
  return Response.json({ ok: true });
}
