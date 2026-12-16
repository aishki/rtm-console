import { type ListFilter, ledgerMatches } from "@/lib/listFilters";
import { scopeLedger } from "@/lib/engine/scope";
import { type PageSlice, pageSlice } from "@/lib/paging";
import type { EngineState } from "@/lib/engine/escalation";
import type { Instance, View } from "@/lib/types";

/** Page sizes the Instance Ledger and the investigation register offer; anything else is read as the first. */
export const LEDGER_PAGE_SIZES = [25, 50, 100] as const;

/** One page of a list the server keeps. */
export interface RowsPage<T> {
  rows: T[];
  /** Rows in the span that match the filter, and in the span at all. */
  matching: number; total: number;
  slice: PageSlice;
}

/** Page `page` of the scoped rows that match. A page past the end clamps to the last. */
export function rowsPage<T>(scoped: T[], matches: (r: T) => boolean, page: number, size: number): RowsPage<T> {
  const per = (LEDGER_PAGE_SIZES as readonly number[]).includes(size) ? size : LEDGER_PAGE_SIZES[0];
  const hits = scoped.filter(matches);
  const slice = pageSlice(hits.length, page, per);
  return { rows: hits.slice(slice.from, slice.to), matching: hits.length, total: scoped.length, slice };
}

/** One page of the viewer's ledger, newest first, after the screen's search and filters. */
export const ledgerPage = (S: EngineState, view: View, filter: ListFilter, page: number, size: number): RowsPage<Instance> =>
  rowsPage(scopeLedger(S, view, S.ledger), ledgerMatches(filter), page, size);
