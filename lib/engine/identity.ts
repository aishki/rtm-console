import { ORGS, type OrgId } from "../orgs";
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

/** A role someone holds on one org's floor. `who` is their uid there; null for admins and senior leaders. */
export interface OrgRole {
  org: OrgId;
  role: Role;
  who: string | null;
}

/**
 * Every org a Domain ID is on. Listed admins and senior leaders are on every org in ORGS, connected or not.
 * Otherwise the ready floors it is found on, in the order given. `floors` lists only connected orgs.
 * null = on none of them; "starting" = on none yet, and a floor is missing or not ready.
 */
export function identifyAcross(
  floors: { org: OrgId; floor: Floor | null }[],
  domainId: string,
  lists: { admins: Set<string>; seniors: Set<string> },
): OrgRole[] | "starting" | null {
  const listed = lists.admins.has(domainId) ? "admin" : lists.seniors.has(domainId) ? "senior" : null;
  if (listed) return ORGS.map(o => ({ org: o.id, role: listed, who: null }));
  const found: OrgRole[] = [];
  for (const { org, floor } of floors) {
    if (!floorReady(floor)) continue;
    const id = identify(floor, domainId, lists);
    if (id && id !== "starting") found.push({ org, role: id.role, who: id.who });
  }
  if (found.length) return found;
  return floors.some(f => !floorReady(f.floor)) ? "starting" : null;
}

const RANK: Record<Role, number> = { admin: 4, senior: 3, mgr: 2, tl: 1, agent: 0 };

/** The org to open on: the highest role (Manager, then Team Lead, then agent), ties by ORGS order. */
export function defaultOrg(roles: OrgRole[]): OrgId {
  const order = (o: OrgId) => ORGS.findIndex(x => x.id === o);
  return [...roles].sort((a, b) => RANK[b.role] - RANK[a.role] || order(a.org) - order(b.org))[0].org;
}
