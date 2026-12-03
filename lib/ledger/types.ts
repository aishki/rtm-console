import type { LeadRow } from "@/lib/engine/leadRows";
import type { LedgerSummary, Stage } from "@/lib/types";

export interface LedgerBar {
  key: string;
  label: string;
  counts: Record<Stage, number> & { total: number };
}

export interface LedgerPageResult {
  rows: import("@/lib/types").Instance[];
  total: number;
  page: number;
  pageSize: number;
  teams: string[];
  summary: LedgerSummary;
}

export interface DashboardLedgerData {
  summary: LedgerSummary;
  byRule: LedgerBar[];
  byAgent: LedgerBar[];
  leadRows: LeadRow[];
}
