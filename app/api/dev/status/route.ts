import { deny, signedIn } from "@/lib/server/guard";
import { devStatus } from "@/lib/server/devStatus";
import { canViewAs } from "@/lib/server/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The Developer area's view of this server: each org's feed and token, open streams, the write queue and the database.
 * Developers only. Needs a sign-in but no running floor: an org without a token is exactly when this is wanted.
 */
export async function GET() {
  const session = await signedIn();
  if (session instanceof Response) return session;
  if (!canViewAs(session.me)) return deny(403, "The Developer area is for developers.");
  return Response.json(await devStatus(), { headers: { "Cache-Control": "no-store" } });
}
