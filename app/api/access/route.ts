import { accessRequest } from "@/lib/server/auth/access";
import { cgsAuth } from "@/lib/server/auth/cgsauth";
import { cgsOne } from "@/lib/server/auth/cgsone";
import { readJson, signedIn } from "@/lib/server/guard";

// The Access screen: who are Admins and Senior Leaders, and changes to that. Signed-in Admins only, on their real role
// (an Admin viewing as someone else still may; nobody else may). Everything answered is decided in lib/server/auth/access.ts.

async function answer(method: "GET" | "POST" | "DELETE", req?: Request): Promise<Response> {
  const session = await signedIn();
  if (session instanceof Response) return session;
  const body = req ? await readJson(req) : {};
  const r = await accessRequest(method, session.me, body, { cgs: cgsOne(), cgsAuth: cgsAuth() });
  return Response.json(r.body, { status: r.status });
}

/** { admins, seniors, history, managedIn }. */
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
