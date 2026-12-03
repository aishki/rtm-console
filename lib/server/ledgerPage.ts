import { type ListFilter, ledgerMatches } from "@/lib/listFilters";
import { scopeLedger } from "@/lib/engine/scope";
import { type PageSlice, pageSlice } from "@/lib/paging";
import type { EngineState } from "@/lib/engine/escalation";
import type { Instance, View } from "@/lib/types";

/** Page sizes the Instance Ledger offers; anything else is read as the first. */
export const LEDGER_PAGE_SIZES = [25, 50, 100] as const;

export interface LedgerPage {
  rows: Instance[];
  /** Call-outs in the span that match the filter, and in the span at all. */
  matching: number; total: number;
  slice: PageSlice;
}

/**
 * One page of the viewer's ledger, newest first, after the screen's search and filters. A page past the end clamps
 * to the last.
 */
export function ledgerPage(S: EngineState, view: View, filter: ListFilter, page: number, size: number): LedgerPage {
  const per = (LEDGER_PAGE_SIZES as readonly number[]).includes(size) ? size : LEDGER_PAGE_SIZES[0];
  const matches = ledgerMatches(filter);
  const scoped = scopeLedger(S, view, S.ledger);
  const hits = scoped.filter(matches);
  const slice = pageSlice(hits.length, page, per);
  return { rows: hits.slice(slice.from, slice.to), matching: hits.length, total: scoped.length, slice };
}
