import { ORGS, type OrgId } from "../orgs";
import type { Role, View } from "../types";
import { domainIdOf } from "./format";
import { peopleFor, type Floor } from "./scope";

/** Who someone is on the floor: the same shape as a View. */
export type Identity = View;

/** True once the floor has at least one agent or person, so roles can be worked out from it. */
export const floorReady = (f: Floor | null): f is Floor => !!f && (f.agents.length > 0 || Object.keys(f.people).length > 0);

/**
 * The pilot's access groups (cgsone `customgroups`): only their members may sign in, and the group sets the role.
 * Admins and Senior Leaders hold their role on every org; Managers, Team Leads and agents must also be found on a floor
 * (by the Domain ID at the end of their Genesys name), which gives them the uid their span is worked out from.
 */
export interface AccessLists { admins: Set<string>; seniors: Set<string>; mgrs: Set<string>; tls: Set<string>; agents: Set<string> }

/** The role the groups give a Domain ID: the highest group they are in, or null when in none (no access). */
export function groupRole(domainId: string, lists: AccessLists): Role | null {
  return lists.admins.has(domainId) ? "admin"
    : lists.seniors.has(domainId) ? "senior"
    : lists.mgrs.has(domainId) ? "mgr"
    : lists.tls.has(domainId) ? "tl"
    : lists.agents.has(domainId) ? "agent"
    : null;
}

/**
 * Who a Domain ID is on one floor. The role is their group's (whatever Genesys says); for a Manager, Team Lead or agent
 * `who` is their uid on the floor, looked for first among people of that role, then anywhere on it. null = no access
 * (in no group, or not on this floor); "starting" = in a group, but the floor is not loaded yet. `domainId` is normalised.
 */
export function identify(f: Floor | null, domainId: string, lists: AccessLists): Identity | "starting" | null {
  const role = groupRole(domainId, lists);
  if (!role) return null;
  if (role === "admin" || role === "senior") return { role, who: null };
  if (!floorReady(f)) return "starting";
  const pools: Record<"mgr" | "tl" | "agent", { key: string; name: string }[]> = {
    mgr: peopleFor(f, "mgr"),
    tl: peopleFor(f, "tl"),
    agent: f.agents.map(a => ({ key: a.uid, name: a.name })),
  };
  const order = [role, ...(["mgr", "tl", "agent"] as const).filter(r => r !== role)];
  for (const r of order) {
    const hits = pools[r].filter(p => domainIdOf(p.name) === domainId).sort((a, b) => a.name.localeCompare(b.name));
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
 * Every org a Domain ID is on, with their group's role. Admins and Senior Leaders are on every org in ORGS, connected or
 * not. Managers, Team Leads and agents: the ready floors they are found on, in the order given. `floors` lists only
 * connected orgs. null = in no group, or on none of the floors; "starting" = on none yet, and a floor is missing or not ready.
 */
export function identifyAcross(
  floors: { org: OrgId; floor: Floor | null }[],
  domainId: string,
  lists: AccessLists,
): OrgRole[] | "starting" | null {
  const role = groupRole(domainId, lists);
  if (!role) return null;
  const listed = role === "admin" || role === "senior" ? role : null;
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
