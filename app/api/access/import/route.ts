import { CSV_ONLY_TEXT, MAX_IMPORT_BYTES, TOO_LARGE_TEXT, isCsvName } from "@/lib/access/csvImport";
import { importRequest } from "@/lib/server/auth/access";
import { cgsAuth } from "@/lib/server/auth/cgsauth";
import { cgsOne } from "@/lib/server/auth/cgsone";
import { deny, signedIn } from "@/lib/server/guard";
import { uploadedFile } from "@/lib/server/upload";

/** Add many people from a CSV file (multipart, field `file`): what happened to each row, and the updated lists. Everything is decided in lib/server/auth/access.ts. */
export async function POST(req: Request) {
  const session = await signedIn();
  if (session instanceof Response) return session;
  const up = await uploadedFile(req);
  if (up instanceof Response) return up;
  if (!isCsvName(up.file.name)) return deny(400, CSV_ONLY_TEXT);
  if (up.file.size > MAX_IMPORT_BYTES) return deny(413, TOO_LARGE_TEXT);
  const r = await importRequest(session.me, await up.file.text(), { cgs: cgsOne(), cgsAuth: cgsAuth() });
  return Response.json(r.body, { status: r.status });
}
