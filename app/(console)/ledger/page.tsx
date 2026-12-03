"use client";

import { useEffect, useMemo, useState } from "react";
import { clock, splitAgent } from "@/lib/engine/format";
import { api, attempt, download } from "@/lib/client/api";
import { usePerms } from "@/lib/client/hooks";
import { useConsole } from "@/lib/client/store";
import { STAGE, STAGE_ORDER } from "@/lib/ui/palette";
import type { Instance, Stage } from "@/lib/types";
import { PurpleButton } from "@/components/ui/buttons";
import { type Column, DataTable } from "@/components/ui/DataTable";
import { type Kpi, KpiTile, PageTitle, StatusPill } from "@/components/ui/primitives";
import { queueFilterOptions } from "@/lib/client/queueOptions";
import { FilterClearIcon } from "@/components/ui/FilterChip";
import { MultiSelect } from "@/components/ui/MultiSelect";
import { SearchBox } from "@/components/ui/SearchBox";
import { withFilter } from "@/lib/listFilters";
import { Select, type SelectOption } from "@/components/ui/Select";
import { Pager } from "@/components/ui/Pager";
import { pageSlice } from "@/lib/paging";
import type { LedgerPageResult } from "@/lib/ledger/types";

const STAGE_FILTERS: SelectOption<Stage | "">[] = [
  { value: "", label: "All stages" },
  { value: "nudge", label: "Nudge (agent)" },
  { value: "lead", label: "Leader alert" },
  { value: "ops", label: "Ops escalation" },
];

/** Name over the domain ID, as on the dashboards. The floor's own call-outs have no ID. */
function AgentCell({ name }: { name: string }) {
  const { who, id } = splitAgent(name);
  return <span className="flex flex-col gap-0.5"><span className="font-semibold">{who}</span>{id && <span className="num text-[11px] text-muted">{id}</span>}</span>;
}

// Every column is as wide as its content except Team, which takes what is left and ellipsises, and the
// comment, which wraps inside a fixed width: the table then fits its panel instead of scrolling sideways.
const COLUMNS: Column<Instance>[] = [
  { key: "n", header: "#", tdClass: "font-ui text-muted", cell: r => r.n },
  { key: "time", header: "Time", tdClass: "num", cell: r => clock(r.t) },
  { key: "agent", header: "Agent", tdClass: "whitespace-nowrap", cell: r => <AgentCell name={r.agent} /> },
  { key: "team", header: "Team", thClass: "w-full min-w-[140px]", tdClass: "max-w-0 truncate text-muted", cell: r => <span title={r.team}>{r.team}</span> },
  { key: "rule", header: "Rule", tdClass: "whitespace-nowrap", cell: r => r.rule },
  // Brand font like its neighbours: the value is words as often as digits ("21s call").
  { key: "val", header: "Value", tdClass: "whitespace-nowrap tabular-nums", cell: r => r.val },
  { key: "stage", header: "Stage", cell: r => <StatusPill tone={STAGE[r.stage]}>{STAGE[r.stage].label}</StatusPill> },
  { key: "inc", header: "Incident", tdClass: "whitespace-nowrap font-ui font-semibold text-purple", cell: r => r.inc || "—" },
  { key: "status", header: "Status", cell: r => <span className={`whitespace-nowrap text-xs font-semibold ${r.status === "open" ? "text-warning-text" : "text-success-text"}`}>{r.status === "open" ? "Open" : "Acknowledged"}</span> },
  { key: "resp", header: "Resp (s)", align: "right", tdClass: "num", cell: r => (r.ackT !== null ? r.ackT - r.t : "—") },
  { key: "cmt", header: "Agent comment", thClass: "min-w-[220px]", tdClass: "text-[13px] text-purple-900", cell: r => (r.cmt ? `“${r.cmt}”` : "—") },
];

/** Fourth tile: the ledger split by escalation stage, as one stacked bar with its legend. */
function StageMix({ byStage }: { byStage: { stage: Stage; count: number }[] }) {
  const total = byStage.reduce((sum, s) => sum + s.count, 0);
  return (
    <div className="flex flex-col justify-between gap-3 rounded-16 bg-white px-[18px] py-4 sm:col-span-2">
      <span className="text-[13px] font-medium text-muted">By escalation stage</span>
      <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-pill bg-page" aria-hidden="true">
        {byStage.filter(s => s.count > 0).map(s => (
          <span key={s.stage} className="h-full min-w-1.5 transition-[flex-grow] duration-200 ease-standard" style={{ flexGrow: s.count, flexBasis: 0, background: STAGE[s.stage].solid }} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1">
        {byStage.map(s => (
          <span key={s.stage} className="flex items-center gap-2 text-xs text-muted">
            <span className="h-2 w-2 rounded-full" style={{ background: STAGE[s.stage].solid }} />
            {STAGE[s.stage].label}
            <span className="num text-sm font-semibold text-ink">{s.count}</span>
            {total > 0 && <span className="num">{Math.round((s.count / total) * 100)}%</span>}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function LedgerPage() {
  const perms = usePerms();
  const toast = useConsole(s => s.toast);
  const liveLedgerSummary = useConsole(s => s.ledgerSummary);
  const view = useConsole(s => s.view);
  const floor = useConsole(s => s.floor);
  const scopeKey = JSON.stringify([floor, view?.role, view?.who]);
  const [stage, setStage] = useState<Stage | "">("");
  const [query, setQuery] = useState("");
  const [queues, setQueues] = useState<string[]>([]);
  const queueMap = useConsole(s => s.queueMap);
  const [search, setSearch] = useState("");
  const [pageState, setPageState] = useState({ key: "", page: 1, size: 50 });
  const [loaded, setLoaded] = useState<{ key: string; data: LedgerPageResult } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query), 250);
    return () => clearTimeout(timer);
  }, [query]);

  const filterKey = JSON.stringify([stage, queues, search.trim()]);
  if (pageState.key !== filterKey) setPageState(s => ({ key: filterKey, page: 1, size: s.size }));
  const page = pageState.key === filterKey ? pageState.page : 1;
  const pageSize = pageState.size;
  const requestKey = JSON.stringify([scopeKey, filterKey, page, pageSize]);
  const result = loaded?.key === requestKey ? loaded.data : null;
  const queueOptions = useMemo(() => queueFilterOptions(result?.teams ?? [], queueMap), [result?.teams, queueMap]);
  const filtering = !!(stage || queues.length || query.trim());

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      setError(null);
      api.ledger({ page, pageSize, q: search.trim(), queues, stage })
        .then(data => {
          if (!active) return;
          setLoaded({ key: requestKey, data });
          if (data.page !== page) setPageState(s => ({ ...s, page: data.page }));
        })
        .catch(e => {
          if (!active) return;
          const message = e instanceof Error ? e.message : "The ledger could not be loaded.";
          setError(message);
          toast("warn", "Could not load the ledger", message);
        })
        .finally(() => { if (active) setLoading(false); });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [page, pageSize, search, queues, stage, requestKey, retry, toast, liveLedgerSummary]);

  const summary = result?.summary;
  const kpis: Kpi[] = summary ? [
    { label: "Total instances", value: summary.total, sub: "This shift · your span", level: "ok" },
    { label: "Open", value: summary.open, sub: !summary.total ? "Nothing logged yet" : summary.open ? `${Math.round(((summary.total - summary.open) / summary.total) * 100)}% acknowledged` : "All acknowledged", level: summary.open > 0 ? "warn" : "ok" },
    { label: "Avg leader response", value: summary.avgResponseSeconds === null ? "—" : `${summary.avgResponseSeconds}s`, sub: summary.acknowledged ? `Across ${summary.acknowledged} acknowledged` : "No acknowledgements yet", level: "ok", muted: !summary.acknowledged },
  ] : [];
  const byStage = summary ? STAGE_ORDER.map(s => ({ stage: s, count: summary.byStage[s] })) : [];
  const rows = result?.rows ?? [];
  const total = result?.total ?? 0;
  const slice = pageSlice(total, result?.page ?? page, pageSize);
  const pager = {
    total, slice, size: pageSize,
    onPage: (next: number) => setPageState(s => ({ ...s, page: next })),
    onSize: (size: number) => setPageState(s => ({ ...s, page: 1, size })),
  };
  const ackAll = async () => {
    const res = await attempt(api.ackAll());
    if (res) toast("info", "Bulk acknowledge", `${res.count} open instance(s) acknowledged across the span.`);
  };

  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end gap-4">
        <PageTitle eyebrow="Review" title="Instance ledger" />
        <div className="flex-1" />
        {perms?.export && (
          // The download holds what the search and filters show.
          <PurpleButton variant="outline" onClick={() => download(withFilter("/api/export/ledger", { q: query, queues, stage }))}>
            {filtering ? `Export ${total} filtered` : "Export CSV"}
          </PurpleButton>
        )}
        {perms?.ackAll && <PurpleButton onClick={ackAll}>Acknowledge all open</PurpleButton>}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-4">
        {kpis.map(k => <KpiTile key={k.label} kpi={k} />)}
        <StageMix byStage={byStage} />
      </div>
      {error && <p role="alert" className="m-0 text-sm text-error-text">{error} <button type="button" className="font-semibold underline" onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
      {/* The filters sit in the table's panel as its header strip. Not overflow-hidden: the queue list has
          to drop out of the panel when few rows are left. */}
      <div className="panel">
        <div className="flex min-h-[38px] flex-wrap items-center gap-3 border-b border-pale-purple px-5 py-3.5">
          <SearchBox value={query} onChange={setQuery} aria-label="Search the ledger by agent" placeholder="Search agent name or ID" className="min-w-[220px] flex-[0_1_320px]" height="h-[38px]" />
          <MultiSelect
            value={queues} onChange={setQueues} options={queueOptions} anyLabel={`All queues (${queueOptions.length})`} countLabel={n => `${n} queues`}
            aria-label="Filter by queue" className="field h-[38px] !max-w-[260px] px-3"
          />
          <Select value={stage} onChange={setStage} options={STAGE_FILTERS} aria-label="Filter by stage" className="field h-[38px] px-3" />
          <div className="flex-1" />
          <span aria-live="polite" className="text-[13px] text-muted">
            {result ? filtering ? `${total} of ${summary!.total} instances` : `${summary!.total} instances` : loading ? "Loading instances…" : "—"}
          </span>
          {filtering && (
            <button type="button" onClick={() => { setQuery(""); setQueues([]); setStage(""); }} className="inline-flex h-8 items-center gap-1.5 rounded-pill border-0 bg-tint px-3 text-[13px] font-semibold text-purple">
              <FilterClearIcon size={18} active />Clear filters
            </button>
          )}
        </div>
        {/* Tall enough to fill the window under the sticky chrome and the filter strip once the page is scrolled to it. */}
        {/* Keyed by page: a new page opens scrolled to its top. */}
        <div key={pager.slice.page} className="max-h-[calc(100vh-250px)] min-h-[420px] overflow-auto rounded-b-[20px]">
          <DataTable columns={COLUMNS} rows={rows} rowKey={r => r.n} stickyHeader padX={12} empty={loading ? "Loading instances…" : "No instances match this filter."} />
        </div>
        <Pager {...pager} noun="instances" className="justify-end border-t border-pale-purple px-5 py-2.5" />
      </div>
    </section>
  );
}
