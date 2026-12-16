import { authorize, deny, readJson } from "@/lib/server/guard";
import { hasPrivateFloor, privateFloor, type DemoRuntime } from "@/lib/server/runtime";
import { canCue, cueAgentName, demoCue } from "@/lib/server/demo";
import { canViewAs } from "@/lib/server/session";

/**
 * A presenter's cue on the caller's own demo floor: { action: "next" | "reset" }. "next" moves the cue agent to their
 * next Overbreak strike (nudge, team lead, operations and an incident); "reset" picks a fresh cue agent.
 * An Admin, including one viewing as another role while "View as" is on; in an agent's view the cue moves that agent. Only while the
 * caller has a demo floor that has warmed. Other sessions' demos are never touched.
 */
export async function POST(req: Request) {
  const ctx = await authorize();
  if (ctx instanceof Response) return ctx;
  const rt = hasPrivateFloor(ctx.sid, "demo") ? privateFloor(ctx.sid, "demo") as DemoRuntime : null;
  // Only a developer can have a demo floor. An Admin without one gets the 409 below; anyone else without the keys is refused here.
  if (!ctx.perms.feed && !(rt && canCue(rt, ctx.perms, canViewAs(ctx.me)))) return deny(403, "Your role does not allow this action.");
  const { action } = await readJson(req);
  if (action !== "next" && action !== "reset") return deny(400, "Unknown cue.");
  const res = rt && demoCue(rt, action, ctx.view.role === "agent" ? ctx.view.who : null);
  if (!rt || !res) return deny(409, "You have no demo floor on, or it is still preparing the shift.");
  // The breach shows on the floor's next second; the call-out fires on the one after.
  return Response.json({ cueAgent: cueAgentName(rt), strikes: res.strikes });
}
