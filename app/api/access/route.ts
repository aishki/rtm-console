import { accessRequest } from "@/lib/server/auth/access";
import { cgsAuth } from "@/lib/server/auth/cgsauth";
import { cgsOne } from "@/lib/server/auth/cgsone";
import { orgFloors } from "@/lib/server/runtime";
import { readJson, signedIn } from "@/lib/server/guard";

// The Access screen: who are Admins and Senior Leaders, and changes to that. Developers (cgsone's rtmdevs group) only,
// whatever their role or the role they view as. Everything answered is decided in lib/server/auth/access.ts.

async function answer(method: "GET" | "POST" | "DELETE", req?: Request): Promise<Response> {
  const session = await signedIn();
  if (session instanceof Response) return session;
  const body = req ? await readJson(req) : {};
  const r = await accessRequest(method, session.me, body, { cgs: cgsOne(), cgsAuth: cgsAuth(), floors: orgFloors() });
  return Response.json(r.body, { status: r.status });
}

/** { admins, seniors, mgrs, tls, agents (with their Towers and LOBs), history, managedIn, canChange }. */
export async function GET() {
  return answer("GET");
}

/** Add { domainId, role: "admin" | "senior" }: the updated lists. */
export async function POST(req: Request) {
  return answer("POST", req);
}

/** Remove { domainId, role }: the updated lists. */
export async function DELETE(req: Request) {
  return answer("DELETE", req);
}
