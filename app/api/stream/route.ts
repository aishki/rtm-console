import { cookies } from "next/headers";
import { resolveView } from "@/lib/engine/scope";
import { type Ctx, authorize } from "@/lib/server/guard";
import { onSessionFloorChange } from "@/lib/server/floor";
import { connectedOrgs } from "@/lib/server/runtime";
import { canViewAs } from "@/lib/server/session";
import { floorInfo, initFixed, initMsg, newSent, sinceNow, tickMsg } from "@/lib/server/snapshot";
import { endStreamWhen, recheckDelayMs } from "@/lib/server/streamLife";
import { streamOpened, streamSent } from "@/lib/server/streamCount";
import type { StreamMsg } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A browser this many messages behind (about a minute) at a re-check has stopped reading: its stream is ended. */
const MAX_BEHIND = 60;

const floorsOf = (ctx: Ctx) => floorInfo(ctx.floor, ctx.orgs, canViewAs(ctx.me), connectedOrgs());

/**
 * Server-sent events: one scoped snapshot on connect, then every engine second a delta with only what changed for
 * this connection. Who the person is and what they view is decided at connect and checked again about every five
 * minutes. The stream stays open while that comes out the same, as a snapshot can be megabytes; it ends when anything
 * differs, and shortly after this session chooses another floor or view (only its own streams). The browser then
 * reconnects through authorize() again, and a 401/403/503 reaches the client's sign-in or denied handling.
 */
export async function GET(req: Request) {
  const jar = await cookies();
  const ctx = await authorize(jar);
  if (ctx instanceof Response) return ctx;
  const rt = ctx.rt;
  const enc = new TextEncoder();
  let close = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (msg: StreamMsg) => {
        const bytes = enc.encode(`data: ${JSON.stringify(msg)}\n\n`);
        controller.enqueue(bytes);
        streamSent(bytes.byteLength);
      };
      const view = resolveView(rt.engine.S, ctx.view);
      let since = sinceNow(rt);
      // What this connection has, so each tick carries only the agents, incidents and counts that changed.
      const sent = newSent();
      const opened = JSON.stringify(initFixed(rt, view, ctx.me, floorsOf(ctx)));
      send(initMsg(rt, view, ctx.me, floorsOf(ctx), sent));
      const stillValid = async () => {
        if ((controller.desiredSize ?? 0) < -MAX_BEHIND) return false;
        const now = await authorize(jar);
        return !(now instanceof Response) && now.rt === rt
          && JSON.stringify(initFixed(rt, resolveView(rt.engine.S, now.view), now.me, floorsOf(now))) === opened;
      };
      const unsubscribe = rt.subscribe(batch => {
        const msg = tickMsg(rt, view, since, batch, sent);
        since = sinceNow(rt);
        try { send(msg); } catch { close(); }
      });
      // Never re-attached to a new floor here: ctx was worked out against the old one, and resolveView would snap a
      // uid it does not know onto someone else. Ending the stream makes the browser reconnect and be identified afresh.
      // Also during a replay: the role comes from the floor chosen, so a new choice can change it.
      const stop = endStreamWhen(() => close(), { recheckMs: recheckDelayMs, stillValid, watchFloor: fn => onSessionFloorChange(ctx.sid, fn) });
      const closed = streamOpened();
      close = () => {
        closed();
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
