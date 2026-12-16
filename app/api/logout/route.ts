import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { sessionCookieOptions } from "@/lib/server/auth/cookie";
import { SESSION_COOKIE } from "@/lib/server/auth/sessions";
import { endBrowserSession } from "@/lib/server/endSession";
import { VIEW_COOKIE } from "@/lib/server/session";

/** Sign out: end this browser's session, stop its own simulator and demo floor, and clear its cookies. Always 200, signed in or not. */
export async function POST(req: Request) {
  const jar = await cookies();
  await endBrowserSession(jar);
  // Cleared with the attributes it was set with.
  jar.set(SESSION_COOKIE, "", { ...sessionCookieOptions(env().APP_ENV, req), maxAge: 0 });
  jar.delete(VIEW_COOKIE);
  return Response.json({ ok: true });
}
