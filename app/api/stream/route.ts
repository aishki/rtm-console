import { resolveView } from "@/lib/engine/scope";
import { authorize } from "@/lib/server/guard";
import { onSessionFloorChange } from "@/lib/server/floor";
import { connectedOrgs } from "@/lib/server/runtime";
import { canViewAs } from "@/lib/server/session";
import { floorInfo, initMsg, newSent, sinceNow, tickMsg } from "@/lib/server/snapshot";
import { endStreamWhen, streamLifetimeMs } from "@/lib/server/streamLife";
import type { StreamMsg } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Server-sent events: one scoped snapshot on connect, then every engine second a delta with only what changed for
 * this connection. Who the person is and what they view is decided once, at connect, so the stream ends when this
 * session chooses another floor (only its own streams) and after about five minutes; the browser reconnects through
 * authorize() again, and a 401/403/503 then reaches the client's sign-in or denied handling.
 */
export async function GET(req: Request) {
  const ctx = await authorize();
  if (ctx instanceof Response) return ctx;
  const rt = ctx.rt;
  const enc = new TextEncoder();
  let close = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (msg: StreamMsg) => controller.enqueue(enc.encode(`data: ${JSON.stringify(msg)}\n\n`));
      const view = resolveView(rt.engine.S, ctx.view);
      let since = sinceNow(rt);
      // What this connection has, so each tick carries only the agents, incidents and counts that changed.
      const sent = newSent();
      send(initMsg(rt, view, ctx.me, floorInfo(ctx.floor, ctx.orgs, canViewAs(ctx.me), connectedOrgs()), sent));
      const unsubscribe = rt.subscribe(batch => {
        const msg = tickMsg(rt, view, since, batch, sent);
        since = sinceNow(rt);
        try { send(msg); } catch { close(); }
      });
      // Never re-attached to a new floor here: ctx was worked out against the old one, and resolveView would snap a
      // uid it does not know onto someone else. Ending the stream makes the browser reconnect and be identified afresh.
      // Also during a replay: the role comes from the floor chosen, so a new choice can change it.
      const stop = endStreamWhen(() => close(), { lifetimeMs: streamLifetimeMs(), watchFloor: fn => onSessionFloorChange(ctx.sid, fn) });
      close = () => {
        stop();
        unsubscribe();
        try { controller.close(); } catch { /* already closed */ }
      };
      req.signal.addEventListener("abort", close);
    },
    cancel() { close(); },
  });

  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" },
  });
}
