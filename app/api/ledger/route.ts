import { readFilter } from "@/lib/listFilters";
import { authorize, deny } from "@/lib/server/guard";
import { ledgerPage } from "@/lib/server/ledgerPage";

/**
 * One page of the Instance Ledger for the caller's span: `page` (from 1) and `size`, after the screen's search and
 * filters (`q`, `queue`, `stage`). The stream carries only the newest call-outs; this is how the screen reads the rest.
 */
export async function GET(req: Request) {
  const ctx = await authorize();
  if (ctx instanceof Response) return ctx;
  if (!ctx.perms.tabs.includes("ledger")) return deny(403, "Your role does not allow this action.");
  const p = new URL(req.url).searchParams;
  const r = ledgerPage(ctx.S, ctx.view, readFilter(p), Number(p.get("page")) || 1, Number(p.get("size")) || 50);
  return Response.json(r, { headers: { "Cache-Control": "no-store" } });
}
