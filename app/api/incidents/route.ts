import { readFilter } from "@/lib/listFilters";
import { authorize, deny } from "@/lib/server/guard";
import { incidentPage } from "@/lib/server/incidentPage";

/**
 * One page of the investigation register for the caller's span: `page` (from 1) and `size`, after the screen's search
 * and queue filter (`q`, `queue`). The stream carries only each agent's counts; this is how the screen reads the rows.
 */
export async function GET(req: Request) {
  const ctx = await authorize();
  if (ctx instanceof Response) return ctx;
  if (!ctx.perms.tabs.includes("dash")) return deny(403, "Your role does not allow this action.");
  const p = new URL(req.url).searchParams;
  const r = incidentPage(ctx.S, ctx.view, readFilter(p), Number(p.get("page")) || 1, Number(p.get("size")) || 25);
  return Response.json(r, { headers: { "Cache-Control": "no-store" } });
}
