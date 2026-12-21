"use client";

import { type FormEvent, useState } from "react";
import { ApiError, api } from "@/lib/client/api";
import { STALE_AFTER, useDevStatus } from "@/lib/client/devStatus";
import type { OrgStatus } from "@/lib/server/devStatus";
import type { OtherOrgQueues } from "@/lib/orgs";
import { notPulled, notPulledText, queueLoadText, queuesByRegion, queuesShort } from "@/lib/client/queueLoad";
import { expectedExpiry, lifeMs, lifeStats } from "@/lib/client/tokenLives";
import { C, Card, DevButton, Dot, Row, ago, etTime, fieldClass, fmtNum, span, HelpTip } from "./ui";

const API_HOST: Record<string, string> = { "US East": "api.mypurecloud.com", "US West": "api.usw2.pure.cloud" };

/** Paste a fresh bearer token for one org. Needs the admin secret, as /admin/token does; the feed reconnects with it. */
function TokenForm({ o, onDone }: { o: OrgStatus; onDone: (text: string) => void }) {
  const { refresh } = useDevStatus();
  const [secret, setSecret] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const j = await api.saveToken(o.org, secret, token);
      setToken("");
      onDone(`Token accepted for ${j.who ?? "an unnamed user"}${j.genesysOrg ? ` in ${j.genesysOrg}` : ""}, watching ${fmtNum(j.queues)} queues${j.forbidden ? ` (${j.forbidden} left out: no permission to read their statistics)` : ""}. The feed is reconnecting.`);
      void refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Request failed. Check that the server is running.");
    } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-12 border border-[#2a2045] bg-[#0d0817] p-4">
      <p className="m-0 text-[13px] leading-normal text-[#8d84a6]">
        Copy the Authorization header from any Genesys request in {o.name} ({API_HOST[o.region] ?? "its API host"}) in the browser&apos;s DevTools Network tab. It is checked with Genesys before it is kept; the floor, ledger and strikes are kept.
      </p>
      <label className="flex flex-col gap-1.5 text-[13px] font-medium text-[#d6d0e6]">
        Admin secret
        <input type="password" value={secret} onChange={e => setSecret(e.target.value)} autoComplete="off" className={`${fieldClass} h-9`} />
      </label>
      <label className="flex flex-col gap-1.5 text-[13px] font-medium text-[#d6d0e6]">
        Bearer token
        <textarea value={token} onChange={e => setToken(e.target.value)} rows={4} autoComplete="off" spellCheck={false} className={`${fieldClass} resize-y py-2 font-mono text-xs`} />
      </label>
      <div className="flex items-center gap-3">
        <DevButton tone="primary" type="submit" disabled={busy || !secret || !token}>{busy ? "Checking…" : "Save token"}</DevButton>
        {error && <span role="alert" className="text-[13px]" style={{ color: C.red }}>{error}</span>}
      </div>
    </form>
  );
}

/**
 * When the feed last answered: "this second" or seconds while it is live, else the kept time (which outlives a
 * restart, when the stale counter starts again from 0) in ET and how long ago.
 */
function lastHeard(o: OrgStatus, stale: boolean): string {
  if (o.running && !stale) return o.staleFor ? `${o.staleFor}s ago` : "this second";
  if (o.lastHeardAt) return `${etTime(o.lastHeardAt)} ET · ${ago(o.lastHeardAt)} ago`;
  return o.running ? `not since start-up (${o.staleFor}s)` : "—";
}

/** Under this long to go, the likely expiry turns amber: time to paste a new token before anyone goes offline. */
const SOON_MS = 2 * 3_600_000;

/**
 * The token's expiry: when Genesys refused it and how long it had lasted, or when it is likely to expire (its paste time
 * plus the shortest life seen so far), or that there is nothing to go on yet.
 */
function expiry(o: OrgStatus, now = Date.now()): { v: string; tone?: string } {
  if (!o.token) return { v: "—" };
  if (o.tokenExpiredAt) {
    const lasted = o.tokenSavedAt ? ` · lasted ${span(Date.parse(o.tokenExpiredAt) - Date.parse(o.tokenSavedAt))}` : "";
    return { v: `expired ${etTime(o.tokenExpiredAt)} ET · ${ago(o.tokenExpiredAt)} ago${lasted}`, tone: C.red };
  }
  const due = expectedExpiry(o.tokenSavedAt, o.tokenExpiredAt, o.tokenLives);
  if (!due) return { v: o.tokenSavedAt ? "not known yet (no token has expired since this was kept)" : "not known (token from the server settings)" };
  const left = Date.parse(due) - now;
  if (left <= 0) return { v: `likely any time now (due ${etTime(due)} ET)`, tone: C.amber };
  return { v: `likely ${etTime(due)} ET · in ${span(left)}`, tone: left < SOON_MS ? C.amber : undefined };
}

/** How the expiry is found, and why one found at start-up can be later than the real one, for the Token expiry label. */
function ExpiryHelp() {
  return (
    <>
      <b className="mb-1 block font-semibold text-white">How the expiry is found</b>
      <p className="m-0">Genesys does not say when a token will expire, so RTM watches for it: the first time Genesys refuses the token, that moment is kept as its expiry. &ldquo;Likely&rdquo; adds the shortest lifetime seen so far to when the token was pasted.</p>
      <b className="mb-1 mt-3 block font-semibold text-white">The catch</b>
      <p className="m-0">RTM keeps the first refusal it <i>sees</i>. A token that died while RTM was stopped, or before this was added, shows as expired when RTM started, not when it really died. Its lifetime is not counted either when RTM does not know when it was pasted (pasted before this was added, or from the server settings). Lifetimes are accurate from the next token pasted here.</p>
    </>
  );
}

function OrgCard({ o }: { o: OrgStatus }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const stale = o.token && o.staleFor >= STALE_AFTER;
  const color = !o.token ? C.grey : stale ? C.amber : C.green;
  const state = !o.token ? "Not connected" : stale ? `Silent ${o.staleFor}s` : o.agentsLoading ? "Loading agents" : "Live";
  return (
    <Card
      title={<span className="inline-flex items-center gap-2"><Dot color={color} ring={!!o.token && !stale} />{o.name}</span>}
      sub={`Genesys ${o.region}`}
      right={<span className="text-xs" style={{ color }}>{state}</span>}
      className="flex-[1_1_340px]"
    >
      <div>
        <Row k="Floor" v={o.running ? `running · ${o.feed}` : "not started"} />
        <Row k="Queues loaded" v={queueLoadText(o.queues)} tone={queuesShort(o.queues) ? C.amber : undefined} />
        <Row k="Agents loaded" v={fmtNum(o.agents)} />
        <Row k="Last heard" v={lastHeard(o, !!stale)} tone={stale ? C.amber : undefined} />
        <Row k="Call-outs" v={`${fmtNum(o.open)} open (any day) · ${fmtNum(o.acked)} acked today`} />
        <Row k={<HelpTip label="How the token expiry is worked out" width={380} trigger="Token expiry"><ExpiryHelp /></HelpTip>} {...expiry(o)} />
        <Row k="Token updated" v={!o.token ? "no token" : o.tokenSavedAt ? `${etTime(o.tokenSavedAt)} ET · ${ago(o.tokenSavedAt)} ago` : "from the server settings"} />
        <Row k="Last updated by" v={!o.tokenSavedAt ? "—" : o.tokenSavedBy ? `${o.tokenSavedBy.name} (${o.tokenSavedBy.domainId})` : "not recorded"} />
        <Row k="Token account" v={!o.tokenSavedAt ? "—" : o.tokenUser ? `${o.tokenUser}${o.tokenOrg ? ` · ${o.tokenOrg}` : ""}` : "not recorded"} />
      </div>
      {done && <p role="status" className="m-0 text-[13px] leading-normal" style={{ color: C.green }}>{done}</p>}
      {open
        ? <TokenForm o={o} onDone={t => { setDone(t); setOpen(false); }} />
        : <div><DevButton tone={stale || !o.token ? "primary" : "plain"} onClick={() => { setOpen(true); setDone(null); }}>{o.token ? "Refresh token" : "Add token"}</DevButton></div>}
    </Card>
  );
}

/**
 * The queues every org's feed loaded, added up per region and listed per org: the count to check against the Genesys
 * console after a release or a region change. Since start-up only: a restart loads them again.
 */
const QUEUE_COLUMNS: [string, string][] = [
  ["Mapped", "Queues the queue map names for that org"],
  ["Watched", "Queues Genesys found in the token's org that the token can read. These are the ones polled."],
  ["Not in org", "Mapped queues Genesys doesn't have. A wrong-region token usually shows up here."],
  ["No permission", "Found, but the token can't read their statistics, so they're left out"],
  ["Members in", "Watched queues whose members loaded"],
  ["Loaded", "When the counts were taken (ET)"],
];

/** What each column of the Queues loaded card means, for its question mark. */
function QueueColumnsHelp() {
  return (
    <>
      <b className="mb-2 block font-semibold text-white">What the columns mean</b>
      <table className="w-full border-collapse">
        <tbody>
          {QUEUE_COLUMNS.map(([k, v]) => (
            <tr key={k} className="border-t border-[#3a2d5c] first:border-t-0">
              <th scope="row" className="whitespace-nowrap py-1.5 pr-4 text-left align-top font-medium text-white">{k}</th>
              <td className="py-1.5 align-top">{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="m-0 mt-2 text-xs text-[#a59cbf]">After a release or a region change, compare Watched with the Genesys console. If they differ, the other columns say why, and the list under the table names each queue not pulled, including map rows for orgs RTM has no feed for. Queues with a blank Org are listed on their own: every org looks for them, so they show as not in this org under the orgs that don&apos;t have them.</p>
    </>
  );
}

function QueuesByRegion({ orgs, other, noOrg }: { orgs: OrgStatus[]; other: OtherOrgQueues[]; noOrg: string[] }) {
  const regions = queuesByRegion(orgs);
  const th = "pb-2 text-right font-medium";
  const td = "num py-2 text-right font-mono text-[#d6d0e6]";
  return (
    <Card title={<span className="inline-flex items-center gap-2">Queues loaded<HelpTip label="What the Queues loaded columns mean"><QueueColumnsHelp /></HelpTip></span>} sub="per region and org, since start-up · check against the Genesys console">
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr className="text-left text-xs text-[#8d84a6]">
            <th scope="col" className="pb-2 font-medium">Region / org</th>
            <th scope="col" className={th}>Mapped</th>
            <th scope="col" className={th}>Watched</th>
            <th scope="col" className={`hidden sm:table-cell ${th}`}>Not in org</th>
            <th scope="col" className={`hidden sm:table-cell ${th}`}>No permission</th>
            <th scope="col" className={th}>Members in</th>
            <th scope="col" className={`hidden md:table-cell ${th}`}>Loaded</th>
          </tr>
        </thead>
        <tbody>
          {regions.map(r => [
            <tr key={r.region} className="border-t border-[#2a2045]">
              <td className="py-2 font-semibold text-[#ece8f6]">{r.region}{r.reported < r.orgs && <span className="font-normal text-[#8d84a6]"> · {r.orgs - r.reported} of {r.orgs} not loaded</span>}</td>
              <td className={`${td} text-[#ece8f6]`}>{fmtNum(r.mapped)}</td>
              <td className={`${td} text-[#ece8f6]`}>{fmtNum(r.watched)}</td>
              <td className={`hidden sm:table-cell ${td}`}>{fmtNum(r.notInOrg)}</td>
              <td className={`hidden sm:table-cell ${td}`}>{fmtNum(r.forbidden)}</td>
              <td className={`${td} text-[#ece8f6]`}>{fmtNum(r.withMembers)}</td>
              <td className={`hidden md:table-cell ${td}`} />
            </tr>,
            ...orgs.filter(o => o.region === r.region).map(o => {
              const q = o.queues;
              const tone = queuesShort(q) ? { color: C.amber } : undefined;
              return (
                <tr key={o.org} className="border-t border-[#1b1330]">
                  <td className="py-2 pl-4 text-[#d6d0e6]">{o.name}</td>
                  <td className={td}>{q ? (q.mapped === null ? `view ${fmtNum(q.found)}` : fmtNum(q.mapped)) : "—"}</td>
                  <td className={td} style={tone}>{q ? fmtNum(q.watched) : "—"}</td>
                  <td className={`hidden sm:table-cell ${td}`}>{q && q.mapped !== null ? fmtNum(Math.max(0, q.mapped - q.found)) : "—"}</td>
                  <td className={`hidden sm:table-cell ${td}`}>{q ? fmtNum(q.forbidden) : "—"}</td>
                  <td className={td}>{!q ? "—" : q.withMembers === null ? "loading" : fmtNum(q.withMembers)}</td>
                  <td className={`hidden md:table-cell ${td}`}>{q ? `${etTime(q.at)} ET` : "—"}</td>
                </tr>
              );
            }),
          ])}
        </tbody>
      </table>
      <p className="m-0 text-xs leading-normal text-[#8d84a6]">An org with no queue map watches the saved view instead.</p>
      {orgs.map(o => <NotPulledList key={o.org} name={o.name} groups={notPulled(o.queues)} />)}
      <NotPulledList
        name="Orgs RTM does not watch" groups={other.map(g => ({ why: g.org, names: g.queues }))}
        note="in the queue map, but RTM has no feed for these orgs"
      />
      <NotPulledList
        name="No Org in the queue map" groups={noOrg.length ? [{ why: "Blank Org", names: noOrg }] : []} label="to fix"
        heading="Queue map: queues with no Org" note="every org looks for these; fill in the Org column and upload the map again"
      />
    </Card>
  );
}

/**
 * The queues one org's feed is not pulling, named under each reason, folded until opened (a wrong-region token can leave
 * out hundreds). Copy puts them all on the clipboard, one a line. Nothing shows when every queue is pulled.
 */
function NotPulledList({ name, groups, note, label = "not pulled", heading }: { name: string; groups: ReturnType<typeof notPulled>; note?: string; label?: string; heading?: string }) {
  const [copied, setCopied] = useState(false);
  if (!groups.length) return null;
  const total = groups.reduce((n, g) => n + g.names.length, 0);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(notPulledText(name, groups, heading));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard refused (not focused, or not allowed): the names are still on screen to select */ }
  };
  return (
    <details className="group rounded-[12px] border border-[#2a2045] bg-[#0d0817] text-[13px]">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-2.5 [&::-webkit-details-marker]:hidden">
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true" className="shrink-0 -rotate-90 text-[#8d84a6] transition-transform duration-200 group-open:rotate-0 motion-reduce:transition-none">
          <path d="m2.2 4.3 3.8 3.8 3.8-3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="font-semibold text-[#ece8f6]">{name}</span>
        <span style={{ color: C.amber }}>{fmtNum(total)} queue{total === 1 ? "" : "s"} {label}</span>
        <span className="hidden text-[#8d84a6] sm:inline">· {note ?? groups.map(g => `${fmtNum(g.names.length)} ${g.why.toLowerCase()}`).join(" · ")}</span>
      </summary>
      <div className="flex flex-col gap-3 border-t border-[#2a2045] px-3.5 py-3">
        {groups.map(g => (
          <div key={g.why}>
            <b className="mb-1 block text-xs font-medium text-[#8d84a6]">{g.why} ({fmtNum(g.names.length)})</b>
            <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-x-4 gap-y-0.5 p-0 font-mono text-xs text-[#d6d0e6]">
              {g.names.map(n => <li key={n} className="truncate" title={n}>{n}</li>)}
            </ul>
          </div>
        ))}
        <div className="flex items-center gap-3">
          <DevButton onClick={copy}>Copy names</DevButton>
          <span role="status" className="text-xs" style={{ color: C.green }}>{copied ? "Copied" : ""}</span>
        </div>
      </div>
    </details>
  );
}

/**
 * How long pasted tokens last before Genesys refuses them, per org, and each past token: the pattern that says when to
 * paste the next one. A token replaced before it expired is not a life: only expiries are measured.
 */
function TokenLives({ orgs }: { orgs: OrgStatus[] }) {
  const rows = orgs.flatMap(o => o.tokenLives.map(l => ({ o, l }))).sort((a, b) => b.l.expiredAt.localeCompare(a.l.expiredAt));
  return (
    <Card title="Token lifetimes" sub="from paste to the first refusal by Genesys · newest first">
      <div>
        {orgs.map(o => {
          const st = lifeStats(o.tokenLives);
          return <Row key={o.org} k={o.name} v={st ? `${span(st.shortest)} shortest · ${span(st.median)} typical · ${span(st.longest)} longest · ${st.count} token${st.count === 1 ? "" : "s"}` : "no expiry seen yet"} />;
        })}
      </div>
      {rows.length > 0 && (
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="text-left text-xs text-[#8d84a6]">
              <th scope="col" className="pb-2 font-medium">Org</th>
              <th scope="col" className="pb-2 font-medium">Pasted</th>
              <th scope="col" className="pb-2 font-medium">Expired</th>
              <th scope="col" className="pb-2 text-right font-medium">Lasted</th>
              <th scope="col" className="hidden pb-2 pl-4 font-medium sm:table-cell">Token account</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ o, l }) => (
              <tr key={`${o.org}-${l.expiredAt}`} className="border-t border-[#1b1330]">
                <td className="py-2 text-[#d6d0e6]">{o.name}</td>
                <td className="num py-2 font-mono text-[#d6d0e6]">{etTime(l.savedAt)} ET</td>
                <td className="num py-2 font-mono text-[#d6d0e6]">{etTime(l.expiredAt)} ET</td>
                <td className="num py-2 text-right font-mono text-[#ece8f6]">{span(lifeMs(l))}</td>
                <td className="hidden py-2 pl-4 text-[#8d84a6] sm:table-cell">{l.tokenUser ?? "not recorded"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="m-0 text-xs leading-normal text-[#8d84a6]">The likely expiry on each org adds the shortest life to when its token was pasted. A token replaced before it expired adds nothing here: only expiries are measured.</p>
    </Card>
  );
}

/** Each org's Genesys feed and its token, and the stream to browsers. The only place to refresh a token from the console. */
export function Feeds() {
  const { status: s } = useDevStatus();
  if (!s) return <p className="m-0 font-mono text-sm text-[#8d84a6]">Reading the server…</p>;
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-[28px] font-semibold tracking-[-0.02em]">Feeds &amp; tokens</h1>
        <p className="m-0 max-w-[720px] text-sm leading-normal text-[#8d84a6]">Each Genesys org&apos;s live feed. A feed counts as silent after {STALE_AFTER}s with no answer from Genesys. A token lasts about a day; when a feed goes silent, an expired token is the usual cause.</p>
      </div>
      <div className="flex flex-wrap items-stretch gap-3.5">
        {s.orgs.map(o => <OrgCard key={o.org} o={o} />)}
      </div>
      <QueuesByRegion orgs={s.orgs} other={s.otherOrgs ?? []} noOrg={s.noOrg ?? []} />
      <TokenLives orgs={s.orgs} />
      <div className="flex flex-wrap items-stretch gap-3.5">
        <Card title="Stream to browsers" sub="one live connection per open RTM tab" className="flex-[1_1_340px]">
          <div>
            <Row k="Streams open now" v={fmtNum(s.streams.open)} />
            <Row k="Opened since start-up" v={fmtNum(s.streams.opened)} />
          </div>
        </Card>
      </div>
    </>
  );
}
