"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { DevStatus, OrgStatus } from "@/lib/server/devStatus";
import { api } from "./api";

/** How often the Developer area reads the server's status, while the tab is visible. */
export const POLL_MS = 10_000;
/** Readings kept for the sparklines: about five minutes at POLL_MS. */
const KEEP = 30;
/** Log lines kept. */
const LOG_KEEP = 200;
/** A Genesys feed this many seconds silent counts as stale (the engine's "feed not responding" rule defaults to 30). */
export const STALE_AFTER = 30;

/**
 * AWS's price per GB for data out to the internet from us-east-1 (the first 10 TB a month), in US dollars. An estimate:
 * the real bill depends on the month's total and on compression in nginx. Update it if AWS changes the price.
 */
export const DATA_OUT_USD_PER_GB = 0.09;
const GB = 1024 ** 3;
/** The estimated AWS charge for sending this many bytes out. */
export const dataOutCost = (bytes: number): number => (bytes / GB) * DATA_OUT_USD_PER_GB;
const etDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
/** Bytes the stream sent today (Eastern), as of the reading. */
export const sentToday = (s: DevStatus): number => s.streams.sent.find(d => d.day === etDay.format(new Date(s.at)))?.bytes ?? 0;

export type LogKind = "ok" | "info" | "warn" | "retry" | "error";
export interface LogLine { at: string; kind: LogKind; src: string; msg: string }

export interface DevStatusState {
  status: DevStatus | null;
  /** Earlier readings, oldest first, the latest last. */
  history: DevStatus[];
  /** What changed between readings while this page was open, newest first. */
  log: LogLine[];
  error: string | null;
  /** Read now, outside the schedule (after an action). */
  refresh(): Promise<void>;
}

export const DevStatusContext = createContext<DevStatusState | null>(null);

export function useDevStatus(): DevStatusState {
  const s = useContext(DevStatusContext);
  if (!s) throw new Error("useDevStatus is used outside the Developer area.");
  return s;
}

const shortOrg = (o: OrgStatus) => `feed.${o.org === "commercial" ? "com" : o.org}`;
const hhmmss = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour12: false, timeZone: "America/New_York" });

/** The log lines for what differs between two readings. The first reading says where things stand. */
export function changes(prev: DevStatus | null, next: DevStatus): LogLine[] {
  const at = hhmmss(next.at);
  const out: LogLine[] = [];
  if (!prev) {
    out.push({ at, kind: "info", src: "status", msg: `watching ${next.server.commit ? `commit ${next.server.commit}` : "this server"} · ${next.server.store} store · ${next.streams.open} streams open` });
    for (const o of next.orgs) {
      if (!o.token) out.push({ at, kind: "info", src: shortOrg(o), msg: "no token · not connected" });
      else if (o.staleFor >= STALE_AFTER) out.push({ at, kind: "warn", src: shortOrg(o), msg: `stale for ${o.staleFor}s` });
      else out.push({ at, kind: "ok", src: shortOrg(o), msg: `live · ${o.agents.toLocaleString("en-US")} agents · ${o.open.toLocaleString("en-US")} open` });
    }
    if (next.writes?.lastProblem) out.push({ at: hhmmss(next.writes.lastProblem.at), kind: "retry", src: "store", msg: next.writes.lastProblem.text });
    if (next.dbError) out.push({ at, kind: "error", src: "db", msg: next.dbError });
    return out;
  }
  for (const o of next.orgs) {
    const p = prev.orgs.find(x => x.org === o.org);
    if (!p) continue;
    if (o.tokenSavedAt && o.tokenSavedAt !== p.tokenSavedAt) out.push({ at, kind: "ok", src: shortOrg(o), msg: "token replaced · feed reconnecting" });
    if (o.token !== p.token) out.push({ at, kind: o.token ? "ok" : "warn", src: shortOrg(o), msg: o.token ? "token added" : "token gone" });
    const stale = o.staleFor >= STALE_AFTER, was = p.staleFor >= STALE_AFTER;
    if (stale && !was) out.push({ at, kind: "warn", src: shortOrg(o), msg: `feed silent for ${o.staleFor}s` });
    if (!stale && was) out.push({ at, kind: "ok", src: shortOrg(o), msg: "feed is back" });
    if (o.agentsLoading && !p.agentsLoading) out.push({ at, kind: "info", src: shortOrg(o), msg: "loading agents" });
    if (!o.agentsLoading && p.agentsLoading) out.push({ at, kind: "ok", src: shortOrg(o), msg: `${o.agents.toLocaleString("en-US")} agents loaded` });
  }
  const w = next.writes, pw = prev.writes;
  if (w && pw) {
    if (w.lastProblem && w.lastProblem.at !== pw.lastProblem?.at) out.push({ at: hhmmss(w.lastProblem.at), kind: w.dropped > pw.dropped ? "error" : "retry", src: "store", msg: w.lastProblem.text });
    if (w.failing === 0 && pw.failing > 0) out.push({ at, kind: "ok", src: "store", msg: "writes are going through again" });
  }
  if (next.dbError && next.dbError !== prev.dbError) out.push({ at, kind: "error", src: "db", msg: next.dbError });
  if (next.server.startedAt !== prev.server.startedAt) out.push({ at, kind: "warn", src: "server", msg: "the server restarted" });
  return out;
}

/** Read the status every POLL_MS while the tab is visible (a hidden tab costs nothing), keeping a short history and a log of changes. */
export function useDevStatusPoll(): DevStatusState {
  const [status, setStatus] = useState<DevStatus | null>(null);
  const [history, setHistory] = useState<DevStatus[]>([]);
  const [log, setLog] = useState<LogLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const last = useRef<DevStatus | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await api.devStatus();
      const lines = changes(last.current, next);
      last.current = next;
      setStatus(next);
      setError(null);
      setHistory(h => [...h, next].slice(-KEEP));
      if (lines.length) setLog(l => [...lines.reverse(), ...l].slice(0, LOG_KEEP));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The server's status could not be read.");
    }
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => { if (timer === undefined) { void refresh(); timer = setInterval(() => void refresh(), POLL_MS); } };
    const stop = () => { clearInterval(timer); timer = undefined; };
    const onVisibility = () => (document.hidden ? stop() : start());
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => { stop(); document.removeEventListener("visibilitychange", onVisibility); };
  }, [refresh]);

  return { status, history, log, error, refresh };
}
