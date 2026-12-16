import { actorOf, authorize, deny } from "@/lib/server/guard";
import { canViewAs } from "@/lib/server/session";

/**
 * Acknowledge every open instance in the caller's span. Developers only (members of rtmdevs, whatever role they hold or
 * view as): since 16 Dec 2026 Admins no longer have it, and it moves to the Developer area (backlog item 39). Nothing in
 * the console calls it until that area is built.
 */
export async function POST() {
  const ctx = await authorize();
  if (ctx instanceof Response) return ctx;
  if (!canViewAs(ctx.me)) return deny(403, "Acknowledge all is for developers.");
  const count = ctx.rt.engine.ackAll(actorOf(ctx));
  ctx.rt.publish();
  return Response.json({ count });
}
