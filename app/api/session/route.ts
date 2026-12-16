import { authorize, deny, readJson } from "@/lib/server/guard";
import { resolveView } from "@/lib/engine/scope";
import { canViewAs, isRole, writeView } from "@/lib/server/session";
import { notifySessionFloor } from "@/lib/server/floor";
import { demoViewWho } from "@/lib/server/demo";

export async function GET() {
  const ctx = await authorize();
  if (ctx instanceof Response) return ctx;
  return Response.json({ view: ctx.view, viewAs: canViewAs(ctx.me) });
}

/** "View as" (developers only): switch the role and person this session is scoped to. */
export async function POST(req: Request) {
  const ctx = await authorize();
  if (ctx instanceof Response) return ctx;
  // Group membership decides, not the role viewed as, so a developer viewing as a Team Lead can still switch back.
  if (!canViewAs(ctx.me)) return deny(403, "Only a developer can use View as.");
  const body = await readJson(req);
  if (!isRole(body.role)) return deny(400, "Unknown role.");
  // On the demo floor a bare role switch follows the cue agent: their own view, their lead, their manager.
  const who = typeof body.who === "string" ? body.who : demoViewWho(ctx.rt, body.role);
  const view = resolveView(ctx.S, { role: body.role, who });
  await writeView(view);
  // Streams keep the view they opened with: this session's other tabs reconnect onto the new one.
  notifySessionFloor(ctx.sid);
  return Response.json({ view });
}
