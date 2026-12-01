import { cgsAuth } from "@/lib/server/auth/cgsauth";
import { clientIp } from "@/lib/server/auth/limits";
import { checkDomainId } from "@/lib/server/auth/login";
import { deny, readJson } from "@/lib/server/guard";
import { identityFloor } from "@/lib/server/runtime";
import { accessLists } from "@/lib/server/session";
import { store } from "@/lib/server/store";

/** Sign-in step 1: { domainId } → whether it would get in, with the initials for the "Signing in as" card. */
export async function POST(req: Request) {
  const body = await readJson(req);
  const r = await checkDomainId({ cgs: cgsAuth(), floor: identityFloor, lists: accessLists(), store: store() }, body.domainId, clientIp(req));
  if (r.status !== 200) return deny(r.status, r.error);
  return Response.json({ ok: true, domainId: r.domainId, initials: r.initials });
}
