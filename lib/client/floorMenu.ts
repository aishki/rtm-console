// Pure helpers for the floor switcher (components/chrome/FloorSwitcher.tsx). No browser APIs here.

import { ROLE_LABEL } from "@/lib/engine/rules";
import { ORGS, type OrgId, orgOf } from "@/lib/orgs";
import type { FeedKind, FloorChoice, InitMsg } from "@/lib/types";

/** One line of the switcher: an org with the person's role there (null on a private floor), or a private floor. */
export interface FloorEntry { id: FloorChoice; label: string; role: string | null; notConnected: boolean }

/** The switcher's label for a floor: "Anthem GBD · US West", "Simulator" or "Demo floor". */
export function floorLabel(floor: FloorChoice): string {
  if (floor === "sim") return "Simulator";
  if (floor === "demo") return "Demo floor";
  const o = orgOf(floor);
  return `${o.name} · ${o.region}`;
}

/** What the console says while a floor loads: the floor just chosen, or (at sign-in) the floor in general. */
export function loadingText(floor: FloorChoice | null): string {
  return floor ? `Loading ${floorLabel(floor)}…` : "Loading the floor…";
}

/**
 * What the switcher lists: the person's orgs in ORGS order (Admins and Senior Leaders: all of them), each marked
 * "Not connected" when it has no Genesys token, then, when `canPrivateFloors`, the simulator and the demo floor.
 * One entry or none: there is nothing to switch to, and the switcher hides.
 */
export function floorEntries(orgs: InitMsg["orgs"], canPrivateFloors: boolean): FloorEntry[] {
  const entries: FloorEntry[] = ORGS.flatMap(({ id }) => {
    const on = orgs.find(o => o.org === id);
    return on ? [{ id, label: floorLabel(id), role: ROLE_LABEL[on.role], notConnected: !on.connected }] : [];
  });
  if (canPrivateFloors) for (const id of ["sim", "demo"] as const) entries.push({ id, label: floorLabel(id), role: null, notConnected: false });
  return entries;
}

/** What api.setFloor answers, as far as the toast needs it. */
export interface FloorChosen { feed: FeedKind | null; genesysOrg: OrgId | null; realNames: boolean; notice: string | null }

/** The toast after choosing a floor: its title and text. */
export function chosenMessage(res: FloorChosen): [string, string] {
  if (res.genesysOrg) {
    const o = orgOf(res.genesysOrg);
    return [`Live feed: ${o.name}`, res.notice ?? `Genesys ${o.region}. The first time, agent states take a few minutes to load.`];
  }
  if (res.feed === "demo") return ["Demo floor is on", "The queues and teams are real; every person and everything they do is invented. Nothing is saved, and only you see it."];
  if (res.realNames) return ["Simulation is on", "Team and agent names are real. Every state change, call-out and incident is invented."];
  return ["Simulation is on", "No Genesys roster was available, so the sample teams and names are in use."];
}
