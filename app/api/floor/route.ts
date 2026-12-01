import { defaultOrg } from "@/lib/engine/identity";
import { actorOf, deny, readJson, signedIn } from "@/lib/server/guard";
import { NOT_CONNECTED_TEXT, chooseFloor, notifySessionFloor } from "@/lib/server/floor";
import { connectedOrgs, orgRuntime, privateFloor } from "@/lib/server/runtime";
import { STARTING_TEXT } from "@/lib/server/auth/sessions";
import { usesRealNames } from "@/lib/server/snapshot";
import { cueAgentName } from "@/lib/server/demo";
import { store } from "@/lib/server/store";

/**
 * Choose the floor this session views: { floor }, one of the caller's orgs (Admins and Senior Leaders: any), or, for
 * an Admin (their own role, never a "View as" one), their own simulator or demo floor. Only this session's streams
 * end, so they reconnect onto the new floor; nobody else's console changes.
 * Not authorize(): someone viewing an org that has not started (no token yet) must still be able to switch away.
 * Answers the new floor's summary; `notice` says why an org shows nothing yet (no token, or still starting).
 */
export async function POST(req: Request) {
  const session = await signedIn();
  if (session instanceof Response) return session;
  const choice = chooseFloor(session, (await readJson(req)).floor);
  if (!choice.ok) return deny(choice.status, choice.error);
  const { floor } = choice;
  // A private floor runs before the choice is saved, so the session never points at one that is not there. A new
  // simulator carries the names of the org the person was viewing.
  const rt = floor === "sim" || floor === "demo"
    ? privateFloor(session.sid, floor, session.me.org ?? defaultOrg(session.orgs))
    : orgRuntime(floor) ?? null;
  try {
    await store().setSessionFloor(session.sid, floor);
  } catch (e) {
    console.error(`Could not save a floor choice: ${e instanceof Error ? e.message : "unknown error"}`);
    return deny(503, "Your choice could not be saved. Try again in a minute.");
  }
  store().floorChosen(actorOf(session), floor, new Date());
  notifySessionFloor(session.sid);
  if (!rt) {
    const org = floor === "sim" || floor === "demo" ? null : floor;
    return Response.json({
      floor, feed: null, genesysOrg: org, realNames: false, cueAgent: null,
      notice: org && connectedOrgs().includes(org) ? STARTING_TEXT : NOT_CONNECTED_TEXT,
    });
  }
  return Response.json({ floor, feed: rt.feed.kind, genesysOrg: rt.genesysOrg ?? null, realNames: usesRealNames(rt), cueAgent: cueAgentName(rt), notice: null });
}
