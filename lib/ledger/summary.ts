import type { Instance, LedgerSummary } from "@/lib/types";

export function summarizeLedger(rows: readonly Instance[]): LedgerSummary {
  let open = 0, acknowledged = 0, responseTotal = 0;
  const byStage = { nudge: 0, lead: 0, ops: 0 };
  for (const row of rows) {
    byStage[row.stage]++;
    if (row.status === "open") open++;
    if (row.ackT !== null) {
      acknowledged++;
      responseTotal += row.ackT - row.t;
    }
  }
  return {
    total: rows.length,
    open,
    acknowledged,
    avgResponseSeconds: acknowledged ? Math.round(responseTotal / acknowledged) : null,
    byStage,
  };
}
