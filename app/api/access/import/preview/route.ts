import { previewRequest } from "@/lib/server/auth/access";
import { cgsAuth } from "@/lib/server/auth/cgsauth";
import { cgsOne } from "@/lib/server/auth/cgsone";
import { signedIn } from "@/lib/server/guard";
import { uploadedAccessCsv } from "@/lib/server/upload";

/** What importing a CSV file (multipart, field `file`) would do to each row, checked against the roster. Changes nothing. Everything is decided in lib/server/auth/access.ts. */
export async function POST(req: Request) {
  const session = await signedIn();
  if (session instanceof Response) return session;
  const text = await uploadedAccessCsv(req);
  if (text instanceof Response) return text;
  const r = await previewRequest(session.me, text, { cgs: cgsOne(), cgsAuth: cgsAuth() });
  return Response.json(r.body, { status: r.status });
}
