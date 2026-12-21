import { importRequest } from "@/lib/server/auth/access";
import { cgsAuth } from "@/lib/server/auth/cgsauth";
import { cgsOne } from "@/lib/server/auth/cgsone";
import { orgFloors } from "@/lib/server/runtime";
import { signedIn } from "@/lib/server/guard";
import { uploadedAccessCsv } from "@/lib/server/upload";

/** Add many people from a CSV file (multipart, field `file`): what happened to each row, and the updated lists. Everything is decided in lib/server/auth/access.ts. */
export async function POST(req: Request) {
  const session = await signedIn();
  if (session instanceof Response) return session;
  const text = await uploadedAccessCsv(req);
  if (text instanceof Response) return text;
  const r = await importRequest(session.me, text, { cgs: cgsOne(), cgsAuth: cgsAuth(), floors: orgFloors() });
  return Response.json(r.body, { status: r.status });
}
