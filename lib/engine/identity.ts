import type { Role, View } from "../types";
import { domainIdOf } from "./format";
import { peopleFor, type Floor } from "./scope";

/** Who someone is on the floor: the same shape as a View. */
export type Identity = View;

/** True once the floor has at least one agent or person, so roles can be worked out from it. */
export const floorReady = (f: Floor | null): f is Floor => !!f && (f.agents.length > 0 || Object.keys(f.people).length > 0);

/**
 * The role a Domain ID signs in as. Admins, then Senior Managers, then Managers, Team Leads and agents found on the
 * floor by the Domain ID at the end of their name. null = no access; "starting" = floor not loaded yet and not on a list.
 * `domainId` is already normalised.
 */
export function identify(
  f: Floor | null,
  domainId: string,
  lists: { admins: Set<string>; seniors: Set<string> },
): Identity | "starting" | null {
  if (lists.admins.has(domainId)) return { role: "admin", who: null };
  if (lists.seniors.has(domainId)) return { role: "senior", who: null };
  if (!floorReady(f)) return "starting";
  const pools: [Role, { key: string; name: string }[]][] = [
    ["mgr", peopleFor(f, "mgr")],
    ["tl", peopleFor(f, "tl")],
    ["agent", f.agents.map(a => ({ key: a.uid, name: a.name }))],
  ];
  for (const [role, pool] of pools) {
    const hits = pool.filter(p => domainIdOf(p.name) === domainId).sort((a, b) => a.name.localeCompare(b.name));
    if (hits.length) return { role, who: hits[0].key };
  }
  return null;
}
