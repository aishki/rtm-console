"use client";

import Link from "next/link";
import { useState } from "react";
import { DATA_OUT_USD_PER_GB, type LogKind, STALE_AFTER, dataOutCost, sentToday, useDevStatus } from "@/lib/client/devStatus";
import { FeedPill } from "@/components/chrome/ContextBar";
import { useOpenCounts } from "@/lib/client/hooks";
import type { DevStatus, OrgStatus } from "@/lib/server/devStatus";
import { C, Card, Dot, NotYet, type TileProps, Tile, fmtBytes, fmtNum, fmtUsd, ago, since } from "./ui";

/** Past this estimated AWS charge for one day's stream traffic a developer is warned. Early December 2026 ran at about $25 a day. */
export const COST_WARN_USD = 10;

/** Past this many open call-outs a developer is warned: a backlog that size is what broke Acknowledge all on 10 Dec. */
export const OPEN_WARN = 20_000;

const totalOpen = (s: DevStatus) => s.orgs.reduce((n, o) => n + o.open, 0);

/** Each running org's open call-outs, e.g. "Commercial 4,210 · GBD 536,000". */
const openByOrg = (s: DevStatus) => s.orgs.filter(o => o.running).map(o => `${o.name.replace(/^Anthem /, "")} ${fmtNum(o.open)}`).join(" · ");

/** What needs a developer now, in plain words. */
export function needs(s: DevStatus): string[] {
  const out: string[] = [];
  for (const o of s.orgs) if (o.token && o.staleFor >= STALE_AFTER) out.push(`${o.name}'s feed has been silent for ${o.staleFor}s`);
  if (s.writes && s.writes.dropped > 0) out.push(`${fmtNum(s.writes.dropped)} database write${s.writes.dropped === 1 ? " was" : "s were"} dropped`);
  if (s.writes && s.writes.failing > 0) out.push("database writes are failing");
  if (s.dbError) out.push("the database cannot be read");
  if (dataOutCost(sentToday(s)) > COST_WARN_USD) out.push(`today's stream traffic is about ${fmtUsd(dataOutCost(sentToday(s)))} of AWS data out`);
  if (totalOpen(s) > OPEN_WARN) out.push(`${fmtNum(totalOpen(s))} call-outs are open across all orgs`);
  return out;
}

function feedTile(o: OrgStatus, history: DevStatus[]): TileProps {
  const name = `Gencloud · ${o.name.replace(/^Anthem /, "")}`;
  const spark = history.map(h => h.orgs.find(x => x.org === o.org)?.agents ?? 0);
  if (!o.token) {
    return {
      name, color: C.grey, state: "Not connected", value: "—", spark, note: "no token yet", action: { label: "Add", href: "/developer/feeds" },
      tipHead: `Gencloud feed for ${o.name}`, tip: `No token has been added for this org, so RTM does not read its queues and its agents do not appear. Add connects it.`,
    };
  }
  const stale = o.staleFor >= STALE_AFTER;
  const saved = o.tokenSavedAt ? `token saved ${ago(o.tokenSavedAt)} ago` : "token from the server settings";
  return {
    name, color: stale ? C.amber : C.green, state: stale ? `silent ${o.staleFor}s` : o.agentsLoading ? "Loading" : "Live",
    value: `${fmtNum(o.agents)} agents`, spark, note: saved, action: { label: stale ? "Fix token" : "Refresh", href: "/developer/feeds" },
    tipHead: `Gencloud feed for ${o.name}`,
    tip: stale
      ? `Nothing has come from Genesys for ${o.staleFor} seconds, so agent states for ${o.name} are old. An expired token is the usual cause: put in a fresh one with Fix token.`
      : `${fmtNum(o.agents)} agents are on this org's floor. The feed is live and the ${saved}. Refresh swaps in a new token without restarting the app; the floor and ledger are kept.`,
  };
}

function tiles(s: DevStatus, history: DevStatus[]): TileProps[] {
  const open = totalOpen(s);
  const w = s.writes;
  const out: TileProps[] = [
    s.db
      ? {
          name: "Database", color: s.dbError ? C.red : C.green, state: s.dbError ? "Unreadable" : "Healthy", value: fmtBytes(s.db.bytes),
          spark: history.map(h => h.db?.bytes ?? 0), note: `${s.db.tables[0]?.name ?? "—"} is the largest table`,
          tipHead: "How big the database is",
          tip: `${fmtBytes(s.db.bytes)} is the size of RTM's database now. It should creep up slowly. A sharp jump means something is writing far more than usual and is worth a look before the disk fills. The disk's free space is in the AWS console.`,
        }
      : {
          name: "Database", color: s.dbError ? C.red : C.grey, state: s.dbError ? "Unreadable" : "Memory store", value: "—", note: "nothing is saved",
          tipHead: "No database on this server", tip: "This server keeps everything in memory (PERSISTENCE_MODE is not postgres), so a restart forgets the day. That is normal for local development.",
        },
    {
      name: "Open call-outs", color: open > OPEN_WARN ? C.amber : C.green, state: open > OPEN_WARN ? "High" : "Healthy", value: fmtNum(open),
      spark: history.map(totalOpen), note: openByOrg(s) || `warns over ${fmtNum(OPEN_WARN)}`,
      tipHead: "Call-outs nobody has acknowledged, all orgs, any day",
      tip: `${fmtNum(open)} call-outs are open across all the org floors together (${openByOrg(s) || "no floor running"}). It counts every open one, whatever day it fired: open call-outs carry over midnight until someone acknowledges them, so this keeps growing while nobody does. The Console and Instance Ledger count less, because they show only the floor you are viewing, within your span and filters. Past ${fmtNum(OPEN_WARN)} you are warned, because a backlog that size is what broke Acknowledge all on 10 Dec.`,
    },
    w
      ? {
          name: "Write queue", color: w.dropped ? C.red : w.failing ? C.amber : C.green, state: `${fmtNum(w.dropped)} dropped`,
          value: w.failing ? `failing ×${w.failing}` : `${fmtNum(w.queued)} waiting`, spark: history.map(h => h.writes?.queued ?? 0),
          note: w.lastProblem ? `last problem ${since(w.lastProblem.at)} ago` : "no problems since start-up",
          tipHead: "Database writes",
          tip: `${fmtNum(w.queued)} writes are waiting to be saved; they normally go within a few seconds. A write that fails is tried again after a growing wait, and one that cannot succeed is dropped after 3 tries so the ones behind it can go on. ${w.dropped ? `${fmtNum(w.dropped)} were dropped since the server started: see Health.` : "Nothing was dropped since the server started."}`,
        }
      : {
          name: "Write queue", color: C.grey, state: "No database", value: "—", note: "memory store",
          tipHead: "Database writes", tip: "There is no write queue without a database.",
        },
    {
      name: "Live stream", color: C.green, state: "Live", value: `${fmtNum(s.streams.open)} open`, spark: history.map(h => h.streams.open),
      note: `${fmtNum(s.streams.opened)} opened since start-up`,
      tipHead: "Browsers watching live",
      tip: `${fmtNum(s.streams.open)} browser tabs have the live stream open right now. Each one is sent the floor every second, which is most of the server's network traffic: that is why the AWS bill follows this number.`,
    },
    (() => {
      const bytes = sentToday(s), cost = dataOutCost(bytes);
      return {
        name: "Data out today", color: cost > COST_WARN_USD ? C.amber : C.green, state: `≈ ${fmtUsd(cost)}`, value: fmtBytes(bytes),
        spark: history.map(sentToday), note: `${fmtBytes(Math.round(bytes / Math.max(1, s.streams.open)))} per open stream`, action: { label: "Details", href: "/developer/health#data-out" },
        tipHead: "What the live stream costs today",
        tip: `The stream has sent ${fmtBytes(bytes)} to browsers since midnight Eastern (or since the server started, if later). AWS bills data leaving the server at about $${DATA_OUT_USD_PER_GB} per GB, so that is about ${fmtUsd(cost)}. It is an estimate of this app's share, not the bill: it leaves out compression and everything else on the account. Past ${fmtUsd(COST_WARN_USD)} a day you are warned.`,
      };
    })(),
    ...s.orgs.map(o => feedTile(o, history)),
  ];
  return out;
}

const QUICK = [
  { label: "Refresh a Gencloud token", risk: "safe", color: C.green, href: "/developer/feeds" },
  { label: "Acknowledge all open", risk: "cannot undo", color: C.red, href: "/developer/maintenance" },
  { label: "Switch data source", risk: "this session", color: C.grey, href: "/developer/data" },
  { label: "Add a person to a group", risk: "safe", color: C.green, href: "/developer/access" },
  { label: "Check today's data out", risk: "read only", color: C.grey, href: "/developer/health#data-out" },
  { label: "Try a pop-up", risk: "only you", color: C.grey, href: "/developer/alerts" },
];

const KIND: Record<LogKind, string> = { ok: C.green, info: C.grey, warn: C.amber, retry: C.violet, error: C.red };
const FILTERS: { id: string; label: string }[] = [
  { id: "all", label: "All" }, { id: "warn", label: "Warnings" }, { id: "retry", label: "Retries" }, { id: "feed", label: "Feeds" }, { id: "store", label: "Store" },
];

/** What happened while this page was open, as a terminal. */
function ServerLog() {
  const { log } = useDevStatus();
  const [f, setF] = useState("all");
  const lines = log.filter(l => f === "all" || l.kind === f || l.src.startsWith(f) || (f === "warn" && l.kind === "error"));
  return (
    <section aria-label="Server log" className="overflow-hidden rounded-16 border border-[#221839] bg-[#08050f]">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#1b1330] px-4 py-3">
        <span className="mr-2 inline-flex items-center gap-2 text-sm font-semibold"><Dot color={C.green} ring />Server log</span>
        {FILTERS.map(x => (
          <button
            key={x.id} type="button" aria-pressed={f === x.id} onClick={() => setF(x.id)}
            className={`h-[30px] rounded-8 border px-3 font-mono text-xs font-medium ${f === x.id ? "border-[#3a2d5c] bg-[#241a3d] text-white" : "border-[#2a2045] text-[#b9b1cf] hover:border-[#3a2d5c]"}`}
          >{x.label}</button>
        ))}
        <span className="flex-1" />
        <span className="font-mono text-xs text-[#6f6789]">following · since you opened this page</span>
      </div>
      <div role="log" aria-live="polite" className="flex max-h-[320px] flex-col overflow-y-auto px-4 pb-1 pt-3">
        {lines.length === 0 && <span className="font-mono text-[13px] leading-[1.75] text-[#6f6789]">nothing yet</span>}
        {lines.map((l, i) => (
          <div key={`${l.at}-${i}`} className="flex gap-3.5 font-mono text-[13px] leading-[1.75]">
            <span className="num shrink-0 text-[#6f6789]">{l.at}</span>
            <span className="w-[52px] shrink-0" style={{ color: KIND[l.kind] }}>{l.kind}</span>
            <span className="hidden w-[92px] shrink-0 text-[#8d84a6] sm:inline">{l.src}</span>
            <span className="min-w-0 flex-1 break-words text-[#d6d0e6]">{l.msg}</span>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2.5 px-4 pb-3.5 pt-2.5 font-mono text-[13px] text-[#d6d0e6]">
        <span className="text-[#a98bff]">rtm@console ~</span><span className="text-[#6f6789]">$</span><span>tail status --follow</span>
        <span aria-hidden="true" className="inline-block h-4 w-2 bg-[#a98bff] motion-safe:animate-[caret_1s_steps(1)_infinite]" />
      </div>
    </section>
  );
}

export function Overview() {
  const { status: s, history } = useDevStatus();
  const { openInstances } = useOpenCounts();
  if (!s) return <p className="m-0 font-mono text-sm text-[#8d84a6]">Reading the server…</p>;
  const n = needs(s);
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2.5">
        <h1 className="m-0 text-[36px] font-semibold leading-[1.05] tracking-[-0.02em]">{n.length ? `${n.length} thing${n.length === 1 ? " needs" : "s need"} you` : "All quiet"}</h1>
        <span className="inline-flex items-center gap-2 text-[15px]" style={{ color: n.length ? C.amber : C.green }}>
          <Dot color={n.length ? C.amber : C.green} />{n.length ? n.join(" · ") : "feeds live, writes going through"}
        </span>
        {/* The header's context row is hidden in this area, so the feed pill sits here, top right. */}
        <FeedPill dark className="self-center sm:ml-auto" />
      </div>

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        {tiles(s, history).map(t => <Tile key={t.name} {...t} />)}
      </div>

      <div className="flex flex-wrap items-stretch gap-3.5">
        <Card title="Call-outs created per day" sub="midnight summaries, last 7 days" className="flex-[3_1_560px]">
          <NotYet item="Backlog item 38 · daily_health">
            The chart reads the midnight summaries, which the daily health table will keep. Until then: {fmtNum(openInstances)} call-outs are open on the floor you are viewing, from any day.
          </NotYet>
        </Card>
        <Card title="Quick actions" className="flex-[2_1_360px]">
          <div className="flex flex-col gap-1.5">
            {QUICK.map(q => (
              <Link key={q.label} href={q.href} className="flex min-h-11 items-center gap-3 rounded-[10px] bg-[#1a1230] px-3 text-sm text-[#ece8f6] no-underline hover:bg-[#241a3d]">
                <span className="flex-1">{q.label}</span><span className="text-xs" style={{ color: q.color }}>{q.risk}</span>
              </Link>
            ))}
          </div>
        </Card>
      </div>

      <ServerLog />
    </>
  );
}
