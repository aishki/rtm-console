import type { Actor, FloorChoice, Perms, View } from "@/lib/types";
import type { EngineState } from "@/lib/engine/escalation";
import { PERMS, resolveView } from "@/lib/engine/scope";
import { isOrgId } from "@/lib/orgs";
import type { OrgRole } from "@/lib/engine/identity";
import { type Runtime, connectedOrgs, runtimeForFloor } from "./runtime";
import { NOT_CONNECTED_TEXT, NO_ACCESS_TEXT, STARTING_TEXT } from "./auth/sessions";
import { type Cookies, type Me, type Session, readSession } from "./session";

/** `floor` is the floor the session chose (a replay may be running over it); `orgs` every org the person is on. */
export interface Ctx { sid: string; me: Me; view: View; perms: Perms; rt: Runtime; S: EngineState; floor: FloorChoice; orgs: OrgRole[] }

/** The signed-in person as the audit trail names them: the view they act as, plus their own Domain ID. */
export const actorOf = (ctx: Pick<Ctx, "view" | "me">): Actor => ({ ...ctx.view, domainId: ctx.me.domainId });

export const deny = (status: number, error: string): Response => Response.json({ error }, { status });

/** The signed-in person, or the answer to give: 401 when nobody is signed in, 503 while the floors load, 403 when they are on none. */
export async function signedIn(kept?: Cookies): Promise<Session | Response> {
  const session = await readSession(kept);
  if (!session) return deny(401, "Not signed in.");
  if ("denied" in session) return session.denied === "starting" ? deny(503, STARTING_TEXT) : deny(403, NO_ACCESS_TEXT);
  return session;
}

/** Identify the caller and resolve their span. Every API route starts here. `kept`: cookies read earlier (an open stream's re-check). */
export async function authorize(kept?: Cookies): Promise<Ctx | Response> {
  const session = await signedIn(kept);
  if (session instanceof Response) return session;
  // Their replay, else the floor they chose; 503 while that floor has not started (an org without a token, say).
  const rt = runtimeForFloor(session.sid, session.floor);
  // An org without a token never starts: say so, rather than "starting" (which would suggest waiting).
  if (!rt) return deny(503, isOrgId(session.floor) && !connectedOrgs().includes(session.floor) ? NOT_CONNECTED_TEXT : STARTING_TEXT);
  // The role comes from the floor being viewed; a replay only re-snaps `who` onto its own people.
  const view = resolveView(rt.engine.S, session.view);
  return { sid: session.sid, me: session.me, view, perms: PERMS[view.role], rt, S: rt.engine.S, floor: session.floor, orgs: session.orgs };
}

type Flag = "rulesEdit" | "invAct" | "export" | "ir" | "replay" | "feed" | "mapping";

/** Authorize and require one PERMS flag. */
export async function authorizeFor(flag: Flag): Promise<Ctx | Response> {
  const ctx = await authorize();
  if (ctx instanceof Response) return ctx;
  return ctx.perms[flag] ? ctx : deny(403, "Your role does not allow this action.");
}

/** Authorize a floor-data import. Imports feed the replay, which is off while the caller is on an org's live Genesys floor (their own simulator or demo is fine). */
export async function authorizeImport(): Promise<Ctx | Response> {
  const ctx = await authorizeFor("replay");
  if (ctx instanceof Response) return ctx;
  return isOrgId(ctx.floor) ? deny(403, "Importing floor data is turned off on the live Genesys feed.") : ctx;
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch { return {}; }
}
