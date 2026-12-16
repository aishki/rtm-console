import type { EngineState } from "@/lib/engine/escalation";
import { scopeIncidents } from "@/lib/engine/scope";
import { type ListFilter, incidentMatches } from "@/lib/listFilters";
import type { Incident, View } from "@/lib/types";
import { type RowsPage, rowsPage } from "./ledgerPage";

/** One page of the viewer's investigation register, newest first, after the screen's search and queue filter. */
export const incidentPage = (S: EngineState, view: View, filter: ListFilter, page: number, size: number): RowsPage<Incident> =>
  rowsPage(scopeIncidents(S, view, S.incidents), incidentMatches(filter), page, size);
