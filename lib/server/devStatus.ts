import { execSync } from "node:child_process";
import { statSync } from "node:fs";
import { ORGS, type OrgId, type OtherOrgQueues, noOrgQueues, otherOrgQueues } from "@/lib/orgs";
import { loadQueueMap } from "./queueMapStore";
import type { DbStats, WriteStats } from "@/lib/store/store";
import type { QueueLoad } from "@/lib/feed/FeedSource";
import { queueLoad } from "./queueLoad";
import { orgRuntime } from "./runtime";
import { store } from "./store";
import { streamCounts } from "./streamCount";
import { type TokenLife, genesysToken, tokenFile, tokenMeta } from "./tokenStore";

/** One Genesys org's feed, as the Developer area's Feeds & tokens section shows it. */
export interface OrgStatus {
  org: OrgId; name: string; region: string;
  /** A token is kept (pasted, or seeded from the env variable). */
  token: boolean;
  /** When a token was last pasted on this server; null when only the env variable seeds it. */
  tokenSavedAt: string | null;
  /** Who pasted it in RTM; null when nobody signed in did, or it was pasted before this was kept. */
  tokenSavedBy: { domainId: string; name: string } | null;
  /** Whose Genesys account the token is, and its Genesys org, as Genesys named them when it was pasted. */
  tokenUser: string | null;
  tokenOrg: string | null;
  /** The last time the feed answered (ISO), kept across restarts; null when never heard since this was kept. */
  lastHeardAt: string | null;
  /** When Genesys first refused the current token (ISO); null while it works. */
  tokenExpiredAt: string | null;
  /** Past pasted tokens, saved to expired, oldest first. */
  tokenLives: TokenLife[];
  /** What the feed last reported about its queues since start-up; null until it has loaded them. */
  queues: QueueLoad | null;
  /** The org's floor is running. */
  running: boolean;
  feed: string | null;
  /** Seconds since the feed last said anything. */
  staleFor: number;
  agentsLoading: boolean;
  agents: number;
  /**
   * Call-outs in the floor's memory: every open one, from any day (open call-outs carry over midnight until
   * someone acknowledges them), and today's acknowledged ones (yesterday's leave memory at midnight).
   */
  open: number;
  acked: number;
}

/** What the Developer area reads about this server. Never holds a token or secret. */
export interface DevStatus {
  at: string;
  server: { startedAt: string; rssMb: number; heapMb: number; node: string; commit: string | null; store: "memory" | "postgres" };
  orgs: OrgStatus[];
  /** Queue map rows for orgs the console does not watch: saved, never pulled. */
  otherOrgs: OtherOrgQueues[];
  /** Queue map queues with a blank Org: every org's feed looks for them. */
  noOrg: string[];
  /** Browser streams; `sent` is bytes written to them per Eastern day, last 7 days, since this process started. */
  streams: { open: number; opened: number; sent: { day: string; bytes: number }[] };
  writes: WriteStats | null;
  db: DbStats | null;
  /** Why the database figures are missing, when reading them failed. */
  dbError: string | null;
}

let commit: string | null | undefined;
/** The checked-out commit, read once. Null when this is not a git checkout. */
function headCommit(): string | null {
  if (commit === undefined) {
    try { commit = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"], timeout: 2000 }).toString().trim() || null; } catch { commit = null; }
  }
  return commit;
}

function savedAt(org: OrgId): string | null {
  try { return statSync(tokenFile(org)).mtime.toISOString(); } catch { return null; }
}

export function orgStatus(org: OrgId): OrgStatus {
  const o = ORGS.find(x => x.id === org)!;
  const rt = orgRuntime(org);
  const S = rt?.engine.S;
  let open = 0, acked = 0;
  for (const r of S?.ledger ?? []) if (r.status === "open") open++; else acked++;
  const meta = tokenMeta(org);
  return {
    org, name: o.name, region: o.region, token: !!genesysToken(org), tokenSavedAt: meta.savedAt ?? savedAt(org),
    tokenSavedBy: meta.savedBy, tokenUser: meta.tokenUser, tokenOrg: meta.genesysOrg, lastHeardAt: meta.lastHeardAt,
    tokenExpiredAt: meta.expiredAt, tokenLives: meta.lives, queues: queueLoad(org),
    running: !!rt, feed: rt?.feed.kind ?? null, staleFor: S?.staleFor ?? 0, agentsLoading: S?.agentsLoading ?? false,
    agents: S?.agents.length ?? 0, open, acked,
  };
}

export async function devStatus(now = new Date()): Promise<DevStatus> {
  const s = store();
  const mem = process.memoryUsage();
  let db: DbStats | null = null, dbError: string | null = null;
  if (s.dbStats) {
    try { db = await s.dbStats(); } catch (e) { dbError = e instanceof Error ? e.message : "The database could not be read."; }
  }
  return {
    at: now.toISOString(),
    server: {
      startedAt: new Date(now.getTime() - process.uptime() * 1000).toISOString(),
      rssMb: Math.round(mem.rss / 2 ** 20), heapMb: Math.round(mem.heapUsed / 2 ** 20),
      node: process.version, commit: headCommit(), store: s.kind,
    },
    orgs: ORGS.map(o => orgStatus(o.id)),
    otherOrgs: otherOrgQueues(loadQueueMap()),
    noOrg: noOrgQueues(loadQueueMap()),
    streams: streamCounts(),
    writes: s.writeStats?.() ?? null,
    db, dbError,
  };
}
