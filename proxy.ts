import { type NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, looksLikeSession } from "@/lib/server/auth/cookie";

// The sign-in wall: until a browser holds a session cookie, every page sends it to the sign-in
// screen at "/" and every API route answers 401. Only "/", its sign-in routes and sign-out get through, plus
// /api/desktop: the agent desktop app has no browser to sign in, so those routes check their own key.
// This only checks the cookie's shape (proxy stays edge-safe, with no database); every route then
// checks the session itself (lib/server/guard.ts).

// Sign-out stays reachable with a stale or odd cookie: it only deletes a row by the hash of a session-shaped cookie.
const OPEN = new Set(["/", "/api/login", "/api/login/check", "/api/logout"]);

export function proxy(request: NextRequest) {
  if (looksLikeSession(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  const { pathname, search } = request.nextUrl;
  if (OPEN.has(pathname) || pathname.startsWith("/api/desktop/")) return NextResponse.next();
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const url = request.nextUrl.clone();
  url.pathname = "/";
  url.search = `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // Static files the sign-in screen itself needs stay reachable: Next's assets, the logos, the
  // tab and home-screen icons, and the service worker script.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|sw.js|assets/).*)"],
};
