import { scopeLedger } from "@/lib/engine/scope";
import { readFilter, ledgerMatches } from "@/lib/listFilters";
import { summarizeLedger } from "@/lib/ledger/summary";
import type { LedgerPageResult } from "@/lib/ledger/types";
import { pageSlice } from "@/lib/paging";
import { authorize, deny } from "@/lib/server/guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PAGE_SIZES = new Set([25, 50, 100]);

export async function GET(req: Request): Promise<Response> {
  const ctx = await authorize();
  if (ctx instanceof Response) return ctx;
  if (!ctx.perms.tabs.includes("ledger")) return deny(403, "Your role does not have access to the instance ledger.");

  const params = new URL(req.url).searchParams;
  const page = Number(params.get("page") ?? 1);
  const pageSize = Number(params.get("pageSize") ?? 50);
  if (!Number.isSafeInteger(page) || page < 1) return deny(400, "Page must be a positive integer.");
  if (!Number.isSafeInteger(pageSize) || !PAGE_SIZES.has(pageSize)) return deny(400, "Page size must be 25, 50, or 100.");

  const filter = readFilter(params);
  if (filter.q.length > 200 || filter.queues.length > 100) return deny(400, "Ledger filters are too long.");

  const ledger = scopeLedger(ctx.S, ctx.view, ctx.S.ledger);
  const matching = ledger.filter(ledgerMatches(filter));
  const slice = pageSlice(matching.length, page, pageSize);
  const result: LedgerPageResult = {
    rows: matching.slice(slice.from, slice.to),
    total: matching.length,
    page: slice.page,
    pageSize,
    teams: [...new Set(ledger.map(row => row.team))].sort((a, b) => a.localeCompare(b)),
    summary: summarizeLedger(ledger),
  };
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
