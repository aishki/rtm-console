import { cookies } from "next/headers";
import { cgsAuth } from "@/lib/server/auth/cgsauth";
import { SESSION_COOKIE, SESSION_MAX_AGE } from "@/lib/server/auth/cookie";
import { clientIp } from "@/lib/server/auth/limits";
import { signIn } from "@/lib/server/auth/login";
import { deny, readJson } from "@/lib/server/guard";
import { identityFloor } from "@/lib/server/runtime";
import { VIEW_COOKIE, accessLists } from "@/lib/server/session";
import { store } from "@/lib/server/store";

/** Sign-in step 2: { domainId, password, next? } → the session cookie and where to go. */
export async function POST(req: Request) {
  const body = await readJson(req);
  const r = await signIn(
    { cgs: cgsAuth(), floor: identityFloor, lists: accessLists(), store: store() },
    { domainId: body.domainId, password: body.password, next: body.next },
    { ip: clientIp(req), userAgent: req.headers.get("user-agent") ?? "" },
  );
  if (r.status !== 200) return deny(r.status, r.error);
  const secure = new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
  const jar = await cookies();
  jar.set(SESSION_COOKIE, r.cookie, { path: "/", httpOnly: true, sameSite: "lax", secure, maxAge: SESSION_MAX_AGE });
  // A shared floor PC: the next person never inherits the last one's "View as".
  jar.delete(VIEW_COOKIE);
  return Response.json({ ok: true, next: r.next });
}
