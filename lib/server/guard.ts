import type { Actor, Perms, View } from "@/lib/types";
import type { EngineState } from "@/lib/engine/escalation";
import { PERMS, resolveView } from "@/lib/engine/scope";
import { isOrgId } from "@/lib/orgs";
import { type Runtime, runtimeForFloor } from "./runtime";
import { NO_ACCESS_TEXT, STARTING_TEXT } from "./auth/sessions";
import { type Me, type Session, readSession } from "./session";

export interface Ctx { sid: string; me: Me; view: View; perms: Perms; rt: Runtime; S: EngineState }

/** The signed-in person as the audit trail names them: the view they act as, plus their own Domain ID. */
export const actorOf = (ctx: Ctx): Actor => ({ ...ctx.view, domainId: ctx.me.domainId });

export const deny = (status: number, error: string): Response => Response.json({ error }, { status });

/** The signed-in person, or the answer to give: 401 when nobody is signed in, 503 while the floors load, 403 when they are on none. */
export async function signedIn(): Promise<Session | Response> {
  const session = await readSession();
  if (!session) return deny(401, "Not signed in.");
  if ("denied" in session) return session.denied === "starting" ? deny(503, STARTING_TEXT) : deny(403, NO_ACCESS_TEXT);
  return session;
}

/** Identify the caller and resolve their span. Every API route starts here. */
export async function authorize(): Promise<Ctx | Response> {
  const session = await signedIn();
  if (session instanceof Response) return session;
  // Their replay, else the floor they chose; 503 while that floor has not started (an org without a token, say).
  const rt = runtimeForFloor(session.sid, session.floor);
  if (!rt) return deny(503, STARTING_TEXT);
  // The role comes from the floor being viewed; a replay only re-snaps `who` onto its own people.
  const view = resolveView(rt.engine.S, session.view);
  return { sid: session.sid, me: session.me, view, perms: PERMS[view.role], rt, S: rt.engine.S };
}

type Flag = "rulesEdit" | "invAct" | "export" | "ackAll" | "ir" | "replay" | "feed" | "mapping";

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
  const session = await readSession();
  return session && !("denied" in session) && isOrgId(session.floor) ? deny(403, "Importing floor data is turned off on the live Genesys feed.") : ctx;
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch { return {}; }
}
