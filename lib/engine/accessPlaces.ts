import type { Place } from "@/lib/types";
import { domainIdOf } from "./format";
import { chainAbove, type Floor } from "./scope";

/** One queue someone reaches, with the Tower and LOB of the agent in it ("" when that agent has no mapped place). */
export interface QueueSpot { queue: string; tower: string; lob: string }

/** Where someone sits on the floors: their places (Tower, Sub-Tower, LOB) and their queues, each kept once. */
export interface Reach { places: Place[]; spots: QueueSpot[] }

const NUL = "\u0000";

/**
 * Where each Domain ID sits on the floors, for the Access screen's Tower, LOB and queue filters: an agent's places and
 * queues are their own (`Agent.place`, the queues `members` lists them in); a Team Lead's or Manager's are those of every
 * agent below them. Someone found on a floor with nothing mapped gets empty lists; someone on no floor is not in the map.
 */
export function reachByDomainId(floors: { floor: Pick<Floor, "agents" | "people" | "members"> | null }[]): Map<string, Reach> {
  const out = new Map<string, { places: Map<string, Place>; spots: Map<string, QueueSpot> }>();
  const at = (id: string) => {
    let m = out.get(id);
    if (!m) out.set(id, (m = { places: new Map(), spots: new Map() }));
    return m;
  };
  for (const { floor } of floors) {
    if (!floor) continue;
    const queuesOf = new Map<number, string[]>();
    for (const [queue, ids] of Object.entries(floor.members ?? {})) for (const id of ids) queuesOf.set(id, [...(queuesOf.get(id) ?? []), queue]);
    for (const a of floor.agents) {
      const ids = [domainIdOf(a.name), ...chainAbove(floor.people, a.uid).map(uid => domainIdOf(floor.people[uid]?.name ?? ""))].filter(Boolean);
      const tower = a.place?.tower ?? "", lob = a.place?.lob ?? "";
      for (const id of ids) {
        const m = at(id);
        if (a.place) m.places.set([a.place.tower, a.place.subTower, a.place.lob].join(NUL), { tower: a.place.tower, subTower: a.place.subTower, lob: a.place.lob });
        for (const queue of queuesOf.get(a.id) ?? []) m.spots.set([queue, tower, lob].join(NUL), { queue, tower, lob });
      }
    }
  }
  return new Map([...out].map(([id, m]) => [id, { places: [...m.places.values()], spots: [...m.spots.values()] }]));
}
