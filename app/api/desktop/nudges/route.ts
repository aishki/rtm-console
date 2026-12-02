import { BAD_DOMAIN, reply, NO_KEY, fail, openNudgesAcross, parseDomain, requestKey, testNudges, tooMany } from "@/lib/server/desktop";
import { runningOrgRuntimes } from "@/lib/server/runtime";

/** The agent's open nudges, oldest first, from every org that is running: GET /api/desktop/nudges?usdomain=AH35246. Polled by the agent desktop app. */
export async function GET(req: Request) {
  const key = requestKey(req);
  if (!key) return fail(NO_KEY);
  const domain = parseDomain(new URL(req.url).searchParams.get("usdomain"));
  if (!domain) return fail(BAD_DOMAIN);
  const slow = tooMany(key, "list", domain);
  if (slow) return slow;
  return reply(key === "test" ? testNudges(domain) : openNudgesAcross(runningOrgRuntimes(), domain));
}
