import { actorOf, authorize, deny } from "@/lib/server/guard";
import { canAck } from "@/lib/engine/scope";
import { isDemoPresenter } from "@/lib/server/demo";

/** Acknowledge one call-out: leaders for their span, agents for their own nudges. */
export async function POST(req: Request, { params }: { params: Promise<{ n: string }> }) {
  const ctx = await authorize();
  if (ctx instanceof Response) return ctx;
  if (ctx.view.role === "senior") return deny(403, "Your role does not allow this action.");
  const n = Number((await params).n);
  const rec = ctx.S.ledger.find(r => r.n === n);
  // Out-of-span instances are reported as missing so their existence is not revealed.
  if (!rec || !(canAck(ctx.S, ctx.view, rec) || isDemoPresenter(ctx.rt, ctx.perms, rec))) return deny(404, "Instance not found in your span.");
  // ?via=push: from a desktop alert's Acknowledge button.
  const via = new URL(req.url).searchParams.get("via") === "push" ? "push" : "console";
  const instance = ctx.rt.engine.ack(n, actorOf(ctx), via);
  ctx.rt.publish();
  return Response.json({ instance });
}
