"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { AccessPage, Person } from "@/lib/server/auth/access";
import type { AccessRole } from "@/lib/server/auth/cgsone";
import { api } from "@/lib/client/api";
import { ACCESS_ROLE_ORDER, HISTORY_UNAVAILABLE, LOCKED_NOTE, ROLE_LABEL, SETTINGS_NOTE, canRemove, historyLine, nameOrId, whenText } from "@/lib/client/accessText";
import { AccessImportDialog } from "@/components/access/AccessImportDialog";
import { PurpleButton } from "@/components/ui/buttons";
import { PageTitle } from "@/components/ui/primitives";
import { Select, type SelectOption } from "@/components/ui/Select";

const ROLE_OPTIONS: SelectOption<AccessRole>[] = ACCESS_ROLE_ORDER.map(value => ({ value, label: ROLE_LABEL[value] }));
/** The lists, highest role first: only their members may sign in (the pilot), and the list sets the role. */
const LISTS: { title: string; role: AccessRole; key: "admins" | "seniors" | "mgrs" | "tls" | "agents" }[] = [
  { title: "Admins", role: "admin", key: "admins" },
  { title: "Senior Leaders", role: "senior", key: "seniors" },
  { title: "Managers", role: "mgr", key: "mgrs" },
  { title: "Team Leads", role: "tl", key: "tls" },
  { title: "Agents", role: "agent", key: "agents" },
];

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
        <PageTitle eyebrow="Admin" title="Access" />
        {loadError
          ? <p role="alert" className="m-0 text-base text-[#B00830]">{loadError}</p>
          : <p className="m-0 text-base text-muted">Loading...</p>}
      </section>
    );
  }

  const editable = view.managedIn === "cgsone";
  // Access locked (RTM_ACCESS_LOCKED) and this Admin is not one of the named managers: the buttons stay, disabled.
  const locked = editable && !view.canChange;
  const list = (title: string, r: AccessRole, people: Person[]) => (
    <div className="panel overflow-hidden">
      <div className="panel-head"><h2 className="panel-title">{title}</h2><span className="panel-sub">{people.length}</span></div>
      <ul className="m-0 list-none p-0">
        {people.length === 0 && <li className="px-5 py-3 text-sm text-muted">No one yet.</li>}
        {people.map(p => {
          const key = `${r}:${p.domainId}`;
          return (
            <li key={key} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--border-card)] px-5 py-3 last:border-b-0">
              <span className="min-w-0 break-words font-medium text-ink">{nameOrId(p.name, p.domainId)}</span>
              {p.name && <span className="text-muted">{p.domainId}</span>}
              {p.source === "settings" && <span className="text-xs text-muted">From server settings</span>}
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
    </div>
  );

  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageTitle eyebrow="Admin" title="Access" />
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
      {editable && !locked && importing && <AccessImportDialog page={view} onPage={setView} onClose={() => setImporting(false)} />}
      {error && <p role="alert" className="m-0 text-base text-[#B00830]">{error}</p>}
      <p className="m-0 text-base text-strong">Only the people on these lists can sign in, and the list sets their role. Managers, Team Leads and Agents must also be on a Genesys floor, which gives them their team.</p>
      {LISTS.map(l => <div key={l.role}>{list(l.title, l.role, view[l.key])}</div>)}
      <div className="panel overflow-hidden">
        <div className="panel-head"><h2 className="panel-title">History</h2></div>
        {view.historyUnavailable ? (
          <p className="m-0 px-5 py-3 text-sm text-muted">{HISTORY_UNAVAILABLE}</p>
        ) : view.history.length === 0 ? (
          <p className="m-0 px-5 py-3 text-sm text-muted">No changes yet.</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {view.history.map((h, i) => (
              <li key={`${h.approvedAt}-${i}`} className="flex flex-wrap gap-x-3 border-b border-[var(--border-card)] px-5 py-2.5 text-sm last:border-b-0">
                <span className="text-muted">{whenText(h.approvedAt)}</span>
                <span className="min-w-0 break-words text-ink">{historyLine(h)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
