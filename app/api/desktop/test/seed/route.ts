import { readJson } from "@/lib/server/guard";
import { BAD_DOMAIN, reply, NO_KEY, fail, parseDomain, requestKey, seedTest } from "@/lib/server/desktop";

/**
 * Test key only: add open test nudges for a Domain ID, { usdomain, count? (1-10, default 3), clear? }.
 * They come back from GET /api/desktop/nudges with the test key, and never reach the floor, ledger or database.
 */
export async function POST(req: Request) {
  const key = requestKey(req);
  if (!key) return fail(NO_KEY);
  if (key !== "test") return fail({ status: 403, error: "Seeding is for the test key only." });
  const body = await readJson(req);
  const domain = parseDomain(body.usdomain);
  if (!domain) return fail(BAD_DOMAIN);
  const count = body.count === undefined ? 3 : body.count;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 10) return fail({ status: 400, error: "count must be a whole number from 1 to 10." });
  const result = seedTest(domain, count, body.clear === true);
  return Array.isArray(result) ? reply(result) : fail(result);
}
