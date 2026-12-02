import { readJson } from "@/lib/server/guard";
import { BAD_DOMAIN, reply, NO_KEY, ackNudgeAcross, ackTest, fail, parseDomain, parseRemarks, requestKey, tooMany } from "@/lib/server/desktop";
import { runningOrgRuntimes } from "@/lib/server/runtime";

/** Acknowledge one nudge from the agent desktop app: { usdomain, remarks? }. The console, ledger and web pop-up clear at once. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const key = requestKey(req);
  if (!key) return fail(NO_KEY);
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id) || id < 1) return fail({ status: 404, error: "No nudge with that id for this agent." });
  const body = await readJson(req);
  const domain = parseDomain(body.usdomain);
  if (!domain) return fail(BAD_DOMAIN);
  const slow = tooMany(key, "ack", domain);
  if (slow) return slow;
  const remarks = parseRemarks(body.remarks);
  if (remarks && typeof remarks === "object") return fail(remarks);
  const result = key === "test" ? ackTest(domain, id, remarks) : ackNudgeAcross(runningOrgRuntimes(), domain, id, remarks);
  return "error" in result ? fail(result) : reply(result.nudge);
}
