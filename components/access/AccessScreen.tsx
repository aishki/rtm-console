"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import type { AccessPage, Person } from "@/lib/server/auth/access";
import type { AccessRole } from "@/lib/server/auth/cgsone";
import { api } from "@/lib/client/api";
import { ACCESS_ROLE_ORDER, HISTORY_UNAVAILABLE, LOCKED_NOTE, ROLE_LABEL, SETTINGS_NOTE, canRemove, historyLine, nameOrId, whenText } from "@/lib/client/accessText";
import { NOT_PLACED, NO_FILTER, breakdown, isFiltered, lobsIn, passes, personMatches, placeText, pruned, queuesIn, towersIn, type AccessFilter } from "@/lib/client/accessFilter";
import { MultiSelect, type MultiOption } from "@/components/ui/MultiSelect";
import { FoldPanel } from "@/components/ui/FoldPanel";
import { Pager, usePaged } from "@/components/ui/Pager";
import { SearchBox } from "@/components/ui/SearchBox";
import { AccessImportDialog } from "@/components/access/AccessImportDialog";
import { PurpleButton } from "@/components/ui/buttons";
import { PageTitle } from "@/components/ui/primitives";
import { Select, type SelectOption } from "@/components/ui/Select";

const ROLE_OPTIONS: SelectOption<AccessRole>[] = ACCESS_ROLE_ORDER.map(value => ({ value, label: ROLE_LABEL[value] }));
/** The lists, highest role first: only their members may sign in (the pilot), and the list sets the role. */
type ListKey = "admins" | "seniors" | "mgrs" | "tls" | "agents";
const LISTS: { title: string; role: AccessRole; key: ListKey }[] = [
  { title: "Admins", role: "admin", key: "admins" },
  { title: "Senior Leaders", role: "senior", key: "seniors" },
  { title: "Managers", role: "mgr", key: "mgrs" },
  { title: "Team Leads", role: "tl", key: "tls" },
  { title: "Agents", role: "agent", key: "agents" },
];

/** Rows per page in every list and table on this screen. */
const PAGE_SIZE = 10;

/** Ten rows at a time with a pager under them; back to page 1 when `resetKey` (the filter) changes. */
function Paged<T>({ rows, resetKey = "", noun, children }: { rows: T[]; resetKey?: string; noun: string; children: (rows: T[]) => ReactNode }) {
  const { rows: page, pager } = usePaged(rows, PAGE_SIZE, resetKey);
  return (
    <>
      {children(page)}
      <Pager {...pager} onSize={undefined} noun={noun} className="justify-end border-t border-[var(--border-card)] px-5 py-2" />
    </>
  );
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : "That did not go through. Try again.");

/** Developers (rtmdevs) only: who may sign in and as what (the five access groups), add and remove them, and the history of changes. */
export function AccessScreen() {
  const [view, setView] = useState<AccessPage | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [id, setId] = useState("");
  const [role, setRole] = useState<AccessRole>("agent");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [filter, setFilter] = useState<AccessFilter>(NO_FILTER);
  /** What is typed in each list's search box, by list. */
  const [search, setSearch] = useState<Partial<Record<ListKey, string>>>({});
  const towers = useMemo(() => (view ? towersIn(view) : []), [view]);
  const lobs = useMemo(() => (view ? lobsIn(view, filter) : []), [view, filter]);
  const queues = useMemo(() => (view ? queuesIn(view, filter) : []), [view, filter]);
  const rows = useMemo(() => (view ? breakdown(view, filter) : []), [view, filter]);
  /** A new filter, without the LOBs and queues its Towers (and LOBs) no longer offer. */
  const refilter = (next: AccessFilter) => setFilter(view ? pruned(view, next) : next);

  useEffect(() => {
    let live = true;
    api.access().then(v => { if (live) setView(v); }, e => { if (live) setLoadError(messageOf(e)); });
    return () => { live = false; };
  }, []);

  const run = useCallback(async (action: () => Promise<AccessPage>): Promise<boolean> => {
    setBusy(true); setError(null);
    try { setView(await action()); return true; } catch (e) {
      setError(messageOf(e));
      // The change may or may not have applied: show what is true now, keeping the error.
      try { setView(await api.access()); } catch { /* keep the lists as they were */ }
      return false;
    } finally { setBusy(false); }
  }, []);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!id.trim() || busy) return;
    if (await run(() => api.grantAccess(id.trim(), role))) { setId(""); setAdding(false); }
  };
  const remove = async (p: Person, r: AccessRole) => {
    if (await run(() => api.revokeAccess(p.domainId, r))) setConfirming(null);
  };

  if (!view) {
    return (
      <section className="flex flex-col gap-5">
        <PageTitle eyebrow="Developer" title="Access" />
        {loadError
          ? <p role="alert" className="m-0 text-base text-[#B00830]">{loadError}</p>
          : <p className="m-0 text-base text-muted">Loading...</p>}
      </section>
    );
  }

  const editable = view.managedIn === "cgsone";
  // Access locked (RTM_ACCESS_LOCKED) and this Admin is not one of the named managers: the buttons stay, disabled.
  const locked = editable && !view.canChange;
  const list = (title: string, r: AccessRole, key: ListKey, all: Person[]) => {
    const q = search[key] ?? "";
    // First name, last name, both in any order, or Domain ID.
    const people = q.trim() ? all.filter(p => personMatches(p, q)) : all;
    return (
    <FoldPanel
      title={title} sub={q.trim() ? `${people.length} of ${all.length}` : all.length}
      actions={<SearchBox value={q} onChange={v => setSearch(s => ({ ...s, [key]: v }))} aria-label={`Search ${title}`} placeholder="Search name or Domain ID" className="w-[300px] max-w-full" height="h-9" />}
    >
      <Paged rows={people} resetKey={`${filterKey}|${q}`} noun={title.toLowerCase()}>{page => (
      <ul className="m-0 list-none p-0">
        {people.length === 0 && <li className="px-5 py-3 text-sm text-muted">{q.trim() ? `No one matches "${q.trim()}".` : "No one yet."}</li>}
        {page.map(p => {
          const key = `${r}:${p.domainId}`;
          return (
            <li key={key} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--border-card)] px-5 py-3 last:border-b-0">
              <span className="min-w-0 break-words font-medium text-ink">{nameOrId(p.name, p.domainId)}</span>
              {p.name && <span className="text-muted">{p.domainId}</span>}
              {p.source === "settings" && <span className="text-xs text-muted">From server settings</span>}
              {placeText(p) && <span className={`text-xs ${p.places?.length ? "text-muted" : "text-[#B00830]"}`} title={p.places && p.places.length > 1 ? p.places.map(x => [x.tower, x.subTower, x.lob].filter(Boolean).join(" › ")).join("\n") : undefined}>{placeText(p)}</span>}
              {canRemove(p, view.managedIn) && (
                <span className="ml-auto flex items-center gap-2">
                  {confirming === key ? (
                    <>
                      <span className="text-sm text-strong">Remove {nameOrId(p.name, p.domainId)} as {ROLE_LABEL[r]}?</span>
                      <PurpleButton compact disabled={busy} onClick={() => void remove(p, r)}>Remove</PurpleButton>
                      <PurpleButton compact variant="outline" disabled={busy} onClick={() => setConfirming(null)}>Cancel</PurpleButton>
                    </>
                  ) : (
                    <PurpleButton compact variant="outline" disabled={busy || locked} title={locked ? LOCKED_NOTE : undefined} onClick={() => { setError(null); setConfirming(key); }} aria-label={`Remove ${nameOrId(p.name, p.domainId)} as ${ROLE_LABEL[r]}`}>Remove</PurpleButton>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      )}</Paged>
    </FoldPanel>
    );
  };

  const filtered = isFiltered(filter);
  const towerOptions: MultiOption<string>[] = [
    ...towers.map(t => ({ value: t, label: t })),
    { value: NOT_PLACED, label: "No tower (not on a floor or not mapped)" },
  ];
  const lobOptions: MultiOption<string>[] = lobs.map(l => ({ value: l, label: l }));
  const queueOptions: MultiOption<string>[] = queues.map(q => ({ value: q, label: q }));
  // Every pager goes back to page 1 when the filter changes.
  const filterKey = JSON.stringify(filter);
  const shown = (people: Person[]) => people.filter(p => passes(p, filter));
  // A row picks its Tower and LOB alone (keeping any queues); picking the row already picked clears them.
  const isRow = (tower: string, lob: string) => filter.towers.length === 1 && filter.towers[0] === tower && (lob ? filter.lobs.length === 1 && filter.lobs[0] === lob : !filter.lobs.length);
  const pick = (tower: string, lob: string) => refilter(isRow(tower, lob) ? { ...filter, towers: [], lobs: [] } : { ...filter, towers: [tower], lobs: lob ? [lob] : [] });
  const sum = (k: "mgrs" | "tls" | "agents") => shown(view[k]).length;

  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageTitle eyebrow="Developer" title="Access" />
        <div className="flex items-center gap-3">
          <span className="rounded-20 bg-tint px-3 py-1 text-sm font-medium text-purple-900">{editable ? "Managed in CGS One" : "Managed in server settings"}</span>
          {editable && <PurpleButton variant="outline" disabled={locked || busy} title={locked ? LOCKED_NOTE : undefined} onClick={() => { setError(null); setImporting(true); }}>Import CSV</PurpleButton>}
          {editable && !adding && <PurpleButton disabled={locked} title={locked ? LOCKED_NOTE : undefined} onClick={() => { setError(null); setAdding(true); }}>Add person</PurpleButton>}
        </div>
      </div>
      {!editable && <p className="m-0 text-base text-strong">{SETTINGS_NOTE}</p>}
      {locked && <p className="m-0 text-base text-strong">{LOCKED_NOTE}</p>}
      {editable && !locked && adding && (
        <form onSubmit={e => void add(e)} className="panel flex flex-wrap items-end gap-3 p-4">
          <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm text-muted">
            Domain ID
            <input className="field h-10 px-3" value={id} onChange={e => setId(e.target.value)} autoFocus autoComplete="off" spellCheck={false} placeholder="AG12345" />
          </label>
          <div className="flex flex-col gap-1 text-sm text-muted">
            Role
            <Select value={role} onChange={setRole} options={ROLE_OPTIONS} aria-label="Role" className="field h-10 px-3" />
          </div>
          <PurpleButton type="submit" disabled={busy || !id.trim()}>Add</PurpleButton>
          <PurpleButton variant="outline" disabled={busy} onClick={() => { setAdding(false); setId(""); setError(null); }}>Cancel</PurpleButton>
        </form>
      )}
      {editable && !locked && importing && <AccessImportDialog onPage={setView} onClose={() => setImporting(false)} />}
      {error && <p role="alert" className="m-0 text-base text-[#B00830]">{error}</p>}
      <p className="m-0 text-base text-strong">Only the people on these lists can sign in, and the list sets their role. Managers, Team Leads and Agents must also be on a Genesys floor, which gives them their team.</p>
      <div className="panel flex flex-wrap items-end gap-3 p-4">
        <div className="flex min-w-0 flex-col gap-1 text-sm text-muted">
          Tower
          <MultiSelect value={filter.towers} onChange={towers => refilter({ ...filter, towers })} options={towerOptions} anyLabel={`Every tower (${towers.length})`} countLabel={n => `${n} towers`} aria-label="Filter by tower" className="field h-10 min-w-48 !max-w-[280px] px-3" />
        </div>
        <div className="flex min-w-0 flex-col gap-1 text-sm text-muted">
          LOB
          <MultiSelect value={filter.lobs} onChange={lobs => refilter({ ...filter, lobs })} options={lobOptions} anyLabel={`Every LOB (${lobs.length})`} countLabel={n => `${n} LOBs`} aria-label="Filter by LOB" className="field h-10 min-w-48 !max-w-[280px] px-3" />
        </div>
        <div className="flex min-w-0 flex-col gap-1 text-sm text-muted">
          Queue
          <MultiSelect value={filter.queues} onChange={queues => refilter({ ...filter, queues })} options={queueOptions} anyLabel={`Every queue (${queues.length})`} countLabel={n => `${n} queues`} aria-label="Filter by queue" className="field h-10 min-w-48 !max-w-[320px] px-3" />
        </div>
        {filtered && <PurpleButton variant="outline" onClick={() => setFilter(NO_FILTER)}>Clear filter</PurpleButton>}
        <p className="m-0 ml-auto self-center text-sm text-strong">
          {filtered
            ? <>{sum("mgrs")} Managers · {sum("tls")} Team Leads · {sum("agents")} Agents</>
            : <>{view.admins.length} Admins · {view.seniors.length} Senior Leaders · {view.mgrs.length} Managers · {view.tls.length} Team Leads · {view.agents.length} Agents</>}
        </p>
      </div>
      <FoldPanel title="By Tower and LOB" sub="Managers, Team Leads and Agents · select a row to filter">
        {rows.length === 0 ? (
          <p className="m-0 px-5 py-3 text-sm text-muted">No one on these lists is on a Genesys floor yet, so there are no Towers or LOBs to count.</p>
        ) : (
          <Paged rows={rows} resetKey={filterKey} noun="towers and LOBs">{page => (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th scope="col" className="px-5 py-2 font-medium">Tower</th>
                  <th scope="col" className="px-3 py-2 font-medium">LOB</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Managers</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Team Leads</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Agents</th>
                  <th scope="col" className="px-5 py-2 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {page.map(r => {
                  const none = r.tower === NOT_PLACED;
                  const on = isRow(r.tower, none ? "" : r.lob);
                  return (
                    <tr key={`${r.tower}|${r.lob}`} onClick={() => pick(r.tower, none ? "" : r.lob)} aria-selected={on}
                      className={`cursor-pointer border-t border-[var(--border-card)] hover:bg-tint ${on ? "bg-tint" : ""}`}>
                      <td className="px-5 py-2 text-ink">
                        <button type="button" className="text-left" onClick={e => { e.stopPropagation(); pick(r.tower, none ? "" : r.lob); }}>
                          {none ? "No tower" : r.tower}
                        </button>
                      </td>
                      <td className="px-3 py-2 text-strong">{none ? "Not on a floor or not mapped" : r.lob || "Whole tower"}</td>
                      <td className="num px-3 py-2 text-right text-strong">{r.mgrs}</td>
                      <td className="num px-3 py-2 text-right text-strong">{r.tls}</td>
                      <td className="num px-3 py-2 text-right text-strong">{r.agents}</td>
                      <td className="num px-5 py-2 text-right font-medium text-ink">{r.total}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          )}</Paged>
        )}
        <p className="m-0 border-t border-[var(--border-card)] px-5 py-2 text-xs text-muted">Places and queues come from the Genesys floors: an agent&apos;s queues, and the agents under a Team Lead or Manager. Someone in more than one LOB is counted in each. With queues picked, only the LOBs of those queues count.</p>
      </FoldPanel>
      {filtered && <p className="m-0 text-sm text-muted">Admins ({view.admins.length}) and Senior Leaders ({view.seniors.length}) see every tower, so the filter leaves them out.</p>}
      {LISTS.filter(l => !filtered || (l.key !== "admins" && l.key !== "seniors")).map(l => <div key={l.role}>{list(l.title, l.role, l.key, filtered ? shown(view[l.key]) : view[l.key])}</div>)}
      <FoldPanel title="History" sub={view.historyUnavailable ? undefined : view.history.length}>
        {view.historyUnavailable ? (
          <p className="m-0 px-5 py-3 text-sm text-muted">{HISTORY_UNAVAILABLE}</p>
        ) : view.history.length === 0 ? (
          <p className="m-0 px-5 py-3 text-sm text-muted">No changes yet.</p>
        ) : (
          <Paged rows={view.history} noun="changes">{page => (
          <ul className="m-0 list-none p-0">
            {page.map((h, i) => (
              <li key={`${h.approvedAt}-${i}`} className="flex flex-wrap gap-x-3 border-b border-[var(--border-card)] px-5 py-2.5 text-sm last:border-b-0">
                <span className="text-muted">{whenText(h.approvedAt)}</span>
                <span className="min-w-0 break-words text-ink">{historyLine(h)}</span>
              </li>
            ))}
          </ul>
          )}</Paged>
        )}
      </FoldPanel>
    </section>
  );
}
