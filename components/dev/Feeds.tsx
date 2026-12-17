"use client";

import { type FormEvent, useState } from "react";
import { ApiError, api } from "@/lib/client/api";
import { STALE_AFTER, useDevStatus } from "@/lib/client/devStatus";
import type { OrgStatus } from "@/lib/server/devStatus";
import { C, Card, DevButton, Dot, NotYet, Row, etTime, fieldClass, fmtNum, since } from "./ui";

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
        <Row k="Agents loaded" v={fmtNum(o.agents)} />
        <Row k="Last heard" v={o.running ? (o.staleFor ? `${o.staleFor}s ago` : "this second") : "—"} tone={stale ? C.amber : undefined} />
        <Row k="Call-outs" v={`${fmtNum(o.open)} open (any day) · ${fmtNum(o.acked)} acked today`} />
        <Row k="Token" v={!o.token ? "none" : o.tokenSavedAt ? `saved ${etTime(o.tokenSavedAt)} ET · ${since(o.tokenSavedAt)} ago` : "from the server settings"} />
      </div>
      {done && <p role="status" className="m-0 text-[13px] leading-normal" style={{ color: C.green }}>{done}</p>}
      {open
        ? <TokenForm o={o} onDone={t => { setDone(t); setOpen(false); }} />
        : <div><DevButton tone={stale || !o.token ? "primary" : "plain"} onClick={() => { setOpen(true); setDone(null); }}>{o.token ? "Refresh token" : "Add token"}</DevButton></div>}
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
        <p className="m-0 max-w-[720px] text-sm leading-normal text-[#8d84a6]">Each Genesys org&apos;s live feed. A token lasts about a day; when a feed goes silent, an expired token is the usual cause.</p>
      </div>
      <div className="flex flex-wrap items-stretch gap-3.5">
        {s.orgs.map(o => <OrgCard key={o.org} o={o} />)}
      </div>
      <div className="flex flex-wrap items-stretch gap-3.5">
        <Card title="Stream to browsers" className="flex-[1_1_340px]">
          <div>
            <Row k="Streams open now" v={fmtNum(s.streams.open)} />
            <Row k="Opened since start-up" v={fmtNum(s.streams.opened)} />
            <Row k="Feed counts as silent after" v={`${STALE_AFTER}s`} />
          </div>
        </Card>
        <Card title="Token history" sub="who replaced which token, when" className="flex-[1_1_340px]">
          <NotYet item="Backlog item 39 · not kept yet">Tokens are saved to a file on the server and the time shows above; who saved them is not recorded yet.</NotYet>
        </Card>
      </div>
    </>
  );
}
