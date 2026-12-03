import { agentQueues, leadRows } from "@/lib/engine/leadRows";
import { leadersOf, scopeAgents, scopeIncidents, scopeLedger } from "@/lib/engine/scope";
import type { DashboardLedgerData, LedgerBar } from "@/lib/ledger/types";
import { summarizeLedger } from "@/lib/ledger/summary";
import { authorize, deny } from "@/lib/server/guard";
import type { Instance } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function tally(rows: Instance[], key: (row: Instance) => string, cap?: number, label: (row: Instance) => string = key): LedgerBar[] {
  const counts = new Map<string, LedgerBar>();
  for (const row of rows) {
    const id = key(row);
    const entry = counts.get(id) ?? { key: id, label: label(row), counts: { nudge: 0, lead: 0, ops: 0, total: 0 } };
    entry.counts[row.stage]++;
    entry.counts.total++;
    counts.set(id, entry);
  }
  const sorted = [...counts.values()].sort((a, b) => b.counts.total - a.counts.total);
  return cap ? sorted.slice(0, cap) : sorted;
}

export async function GET(req: Request): Promise<Response> {
  const ctx = await authorize();
  if (ctx instanceof Response) return ctx;
  if (!ctx.perms.tabs.includes("dash")) return deny(403, "Your role does not have access to dashboards.");

  const ledger = scopeLedger(ctx.S, ctx.view, ctx.S.ledger);
  const agents = scopeAgents(ctx.S, ctx.view);
  const incidents = scopeIncidents(ctx.S, ctx.view, ctx.S.incidents);
  const queuesByAgent = agentQueues(agents, ctx.S.members ?? {});
  const queueNames = new Set([...queuesByAgent.values()].flat());
  const queue = new URL(req.url).searchParams.get("queue") ?? "";
  if (queue && !queueNames.has(queue)) return deny(400, "Queue is outside your current view.");

  const rows = leadRows(
    agents,
    uid => {
      const { tl, mgr } = leadersOf(ctx.S.people, uid);
      return { tl: tl?.name ?? null, mgr: mgr?.name ?? null };
    },
    uid => queuesByAgent.get(uid) ?? [],
    ledger,
    incidents,
    queue,
  );
  const data: DashboardLedgerData = {
    summary: summarizeLedger(ledger),
    byRule: tally(ledger, row => row.rule),
    byAgent: tally(ledger.filter(row => !row.isFloor), row => row.agentId ?? row.agent, 8, row => row.agent),
    leadRows: rows,
  };
  return Response.json(data, { headers: { "Cache-Control": "no-store" } });
}
