import { authorize, deny } from "@/lib/server/guard";
import { canViewAs } from "@/lib/server/session";
import type { AgentState } from "@/lib/types";

/** "View as" (signed-in Admins only): every agent's current state by uid, for the person picker. Like the people directory, it is not scoped. */
export async function GET() {
  const ctx = await authorize();
  if (ctx instanceof Response) return ctx;
  if (!canViewAs(ctx.me)) return deny(403, "Only an Admin can use View as.");
  const states: Record<string, AgentState> = {};
  for (const a of ctx.S.agents) states[a.uid] = a.state;
  return Response.json({ states });
}
