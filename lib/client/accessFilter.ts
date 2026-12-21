import type { QueueSpot } from "@/lib/engine/accessPlaces";
import type { AccessView, Person } from "@/lib/server/auth/access";
import type { Place } from "@/lib/types";

/**
 * The Access screen's filter. Each list holds the values picked; empty means every one. Within a list any value matches;
 * across lists, one place (and, with queues picked, one queue in it) must match them all. NOT_PLACED in `towers` is the
 * people the floors give no Tower (on no floor, or nothing mapped).
 */
export interface AccessFilter { towers: string[]; lobs: string[]; queues: string[] }
export const NOT_PLACED = "\u0000not-placed";
export const NO_FILTER: AccessFilter = { towers: [], lobs: [], queues: [] };
export const isFiltered = (f: AccessFilter) => f.towers.length > 0 || f.lobs.length > 0 || f.queues.length > 0;

/** The lists a filter applies to: the roles the floors place. Admins and Senior Leaders see every tower. */
export const PLACED_KEYS = ["mgrs", "tls", "agents"] as const;
type PlacedKey = (typeof PLACED_KEYS)[number];

const placesOf = (p: Person): Place[] => p.places ?? [];
const spotsOf = (p: Person): QueueSpot[] => p.spots ?? [];
const byText = (a: string, b: string) => a.localeCompare(b);
const everyone = (view: AccessView) => PLACED_KEYS.flatMap(k => view[k]);
const sorted = (xs: string[]) => [...new Set(xs)].filter(Boolean).sort(byText);
const towerOk = (f: AccessFilter, tower: string) => !f.towers.length || f.towers.includes(tower || NOT_PLACED);
const lobOk = (f: AccessFilter, tower: string, lob: string) => !f.lobs.length || (!!tower && f.lobs.includes(lob));

/** Every Tower the floors put someone on the lists in, A to Z. */
export const towersIn = (view: AccessView): string[] => sorted(everyone(view).flatMap(p => placesOf(p).map(x => x.tower)));

/** The LOBs in the picked Towers (every Tower when none is), A to Z. A Tower-wide place has no LOB and adds none. */
export const lobsIn = (view: AccessView, f: AccessFilter): string[] =>
  sorted(everyone(view).flatMap(p => placesOf(p).filter(x => towerOk(f, x.tower)).map(x => x.lob)));

/** The queues in the picked Towers and LOBs (all when none are), A to Z. */
export const queuesIn = (view: AccessView, f: AccessFilter): string[] =>
  sorted(everyone(view).flatMap(p => spotsOf(p).filter(s => towerOk(f, s.tower) && lobOk(f, s.tower, s.lob)).map(s => s.queue)));

/** The filter with LOBs and queues no longer offered by its Towers (and LOBs) dropped. */
export function pruned(view: AccessView, f: AccessFilter): AccessFilter {
  const lobs = new Set(lobsIn(view, f));
  const g = { ...f, lobs: f.lobs.filter(l => lobs.has(l)) };
  const queues = new Set(queuesIn(view, g));
  return { ...g, queues: g.queues.filter(q => queues.has(q)) };
}

/**
 * The Tower and LOB pairs of someone that pass the filter, once each; NOT_PLACED (with lob "") stands for having none.
 * With queues picked, only the places of their picked queues count.
 */
function matches(p: Person, f: AccessFilter): { tower: string; lob: string }[] {
  const all = f.queues.length
    ? spotsOf(p).filter(s => f.queues.includes(s.queue)).map(s => (s.tower ? { tower: s.tower, lob: s.lob } : { tower: NOT_PLACED, lob: "" }))
    : placesOf(p).length ? placesOf(p).map(x => ({ tower: x.tower, lob: x.lob })) : [{ tower: NOT_PLACED, lob: "" }];
  const seen = new Map<string, { tower: string; lob: string }>();
  for (const e of all) {
    const placed = e.tower !== NOT_PLACED;
    if (!towerOk(f, placed ? e.tower : "") || !lobOk(f, placed ? e.tower : "", e.lob)) continue;
    seen.set(`${e.tower}\u0000${e.lob}`, e); // two Sub-Towers with the same LOB name: one person, one count
  }
  return [...seen.values()];
}

/** Whether someone on the Manager, Team Lead or Agent list passes the filter. */
export const passes = (p: Person, f: AccessFilter): boolean => !isFiltered(f) || matches(p, f).length > 0;

/** Why someone has no place: not on any floor (so they cannot sign in yet), or on one whose queues are not mapped. */
export const notPlacedText = (p: Person) => (p.places === null ? "Not on a Genesys floor" : "No mapped LOB");

/** One line for where someone sits: their first place, and how many more. */
export function placeText(p: Person): string | null {
  if (p.places === undefined) return null;
  const all = placesOf(p);
  if (!all.length) return notPlacedText(p);
  const first = [all[0].tower, all[0].lob].filter(Boolean).join(" › ");
  return all.length > 1 ? `${first} +${all.length - 1} more` : first;
}

export interface BreakdownRow { tower: string; lob: string; mgrs: number; tls: number; agents: number; total: number }

/**
 * Head counts by Tower and LOB for the three placed roles, over the pairs that pass the filter, A to Z, then the "not
 * placed" row (tower NOT_PLACED) when anyone is in it. Someone in several LOBs counts once in each.
 */
export function breakdown(view: AccessView, f: AccessFilter): BreakdownRow[] {
  const rows = new Map<string, BreakdownRow>();
  for (const k of PLACED_KEYS) {
    for (const p of view[k]) {
      for (const e of matches(p, f)) {
        const key = `${e.tower}\u0000${e.lob}`;
        let r = rows.get(key);
        if (!r) rows.set(key, (r = { tower: e.tower, lob: e.lob, mgrs: 0, tls: 0, agents: 0, total: 0 }));
        r[k as PlacedKey]++;
        r.total++;
      }
    }
  }
  const placed = [...rows.values()].filter(r => r.tower !== NOT_PLACED).sort((a, b) => byText(a.tower, b.tower) || byText(a.lob, b.lob));
  const none = rows.get(`${NOT_PLACED}\u0000`);
  return none ? [...placed, none] : placed;
}

/**
 * Whether someone matches what is typed in a list's search box: every word typed must be part of their name or Domain ID,
 * in any order, ignoring case and commas. "maria", "santos", "santos maria" and "Santos, Maria" all find Maria Santos;
 * "AB12" finds Domain ID AB12345.
 */
export function personMatches(p: Pick<Person, "name" | "domainId">, query: string): boolean {
  const words = query.toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${p.name ?? ""} ${p.domainId}`.toLowerCase();
  return words.every(w => hay.includes(w));
}
