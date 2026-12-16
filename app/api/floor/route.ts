import { defaultOrg } from "@/lib/engine/identity";
import { actorOf, deny, readJson, signedIn } from "@/lib/server/guard";
import { NOT_CONNECTED_TEXT, chooseFloor, notifySessionFloor } from "@/lib/server/floor";
import { isOrgId } from "@/lib/orgs";
import { connectedOrgs, dropPrivateFloor, dropPrivateFloors, hasPrivateFloor, orgRuntime, privateFloor } from "@/lib/server/runtime";
import { STARTING_TEXT } from "@/lib/server/auth/sessions";
import { canViewAs, readSession } from "@/lib/server/session";
import { floorInfo, usesRealNames } from "@/lib/server/snapshot";
import { cueAgentName } from "@/lib/server/demo";
import { store } from "@/lib/server/store";

/**
 * What the floor switcher shows: the floor this session views, every org the person is on (their role there;
 * `connected`: the org has a Genesys token) and whether they may open their own simulator and demo floor.
 * Not signedIn(): the "starting" and "no access" pages carry the switcher too, so someone stuck on an org that has not
 * started can switch away. A session not let in has no orgs to offer (identifyAcross found none), so it gets an empty
 * list rather than an error; only nobody signed in is refused (401).
 */
export async function GET() {
  const session = await readSession();
  if (!session) return deny(401, "Not signed in.");
  if ("denied" in session) return Response.json({ floor: null, orgs: [], canPrivateFloors: false });
  const connected = connectedOrgs();
  const notice = isOrgId(session.floor) && !connected.includes(session.floor) ? NOT_CONNECTED_TEXT : null;
  return Response.json({ ...floorInfo(session.floor, session.orgs, canViewAs(session.me), connected), notice });
}

/**
 * Choose the floor this session views: { floor }, one of the caller's orgs (Admins and Senior Leaders: any), or, for
 * a developer (rtmdevs, whatever role they hold or view as), their own simulator or demo floor. Only this session's streams
 * end, so they reconnect onto the new floor; nobody else's console changes.
 * Not authorize(): someone viewing an org that has not started (no token yet) must still be able to switch away.
 * Choosing an org stops the session's own simulator and demo floor; choosing one of them stops the other (they hold
 * places under the server's cap).
 * Answers the new floor's summary; `notice` says why an org shows nothing yet (no token, or still starting).
 */
export async function POST(req: Request) {
  const session = await signedIn();
  if (session instanceof Response) return session;
  const choice = chooseFloor(session, (await readJson(req)).floor, canViewAs(session.me));
  if (!choice.ok) return deny(choice.status, choice.error);
  const { floor } = choice;
  const isPrivate = floor === "sim" || floor === "demo";
  // A private floor runs before the choice is saved, so the session never points at one that is not there. A new
  // simulator carries the names of the org the person was viewing.
  const started = isPrivate && !hasPrivateFloor(session.sid, floor);
  const rt = isPrivate ? privateFloor(session.sid, floor, session.me.org ?? defaultOrg(session.orgs)) : orgRuntime(floor) ?? null;
  try {
    await store().setSessionFloor(session.sid, floor);
  } catch (e) {
    console.error(`Could not save a floor choice: ${e instanceof Error ? e.message : "unknown error"}`);
    // Nothing points at a private floor started just now; one already running may still be the one on screen.
    if (started) dropPrivateFloor(session.sid, floor);
    return deny(503, "Your choice could not be saved. Try again in a minute.");
  }
  if (!isPrivate) dropPrivateFloors(session.sid);
  else dropPrivateFloor(session.sid, floor === "sim" ? "demo" : "sim");
  store().floorChosen(actorOf(session), floor, new Date());
  notifySessionFloor(session.sid);
  if (!rt) {
    const org = isPrivate ? null : floor;
    return Response.json({
      floor, feed: null, genesysOrg: org, realNames: false, cueAgent: null,
      notice: org && connectedOrgs().includes(org) ? STARTING_TEXT : NOT_CONNECTED_TEXT,
    });
  }
  return Response.json({ floor, feed: rt.feed.kind, genesysOrg: rt.genesysOrg ?? null, realNames: usesRealNames(rt), cueAgent: cueAgentName(rt), notice: null });
}
