import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { DEFAULT_ORG, type OrgId, isOrgId } from "@/lib/orgs";
import { env } from "@/lib/env";

// Each org's Genesys bearer token, as an admin pasted it on /admin/token, and which org the
// floor watches. Kept on this machine so they outlive a restart; the folder is gitignored.
// An org's env variable (TOKEN_ENV) only seeds it until a token is pasted. The token is never logged.

// turbopackIgnore: read at run time only. The build must not trace .rtm/, whose files can be unreadable to the user who builds.
const DIR = () => path.join(/* turbopackIgnore: true */ process.cwd(), ".rtm");

/** The env variable that seeds each org's token. */
type TokenVar = "GENESYS_TOKEN" | "GBD_TOKEN" | "SPECIALTY_TOKEN";
export const TOKEN_ENV: Record<OrgId, TokenVar> = { commercial: "GENESYS_TOKEN", gbd: "GBD_TOKEN", specialty: "SPECIALTY_TOKEN" };

/** Commercial keeps the file it had before there were several orgs. */
export const tokenFile = (org: OrgId, dir = DIR()): string => path.join(dir, org === "commercial" ? "genesys-token" : `genesys-token.${org}`);

// On globalThis: the boot bundle (instrumentation, which starts the org floors) and the route bundles load this
// module separately, and a token pasted on /admin/token must reach the feeds the boot bundle started.
const g = globalThis as typeof globalThis & { __rtmTokenCache?: Map<string, string | null> };
const cached = (g.__rtmTokenCache ??= new Map<string, string | null>());

function stored(file: string): string | null {
  try { return readFileSync(file, "utf8").trim() || null; } catch { return null; }
}

/** The token an org's feed should use: the last one pasted, else its env variable (TOKEN_ENV). */
export function genesysToken(org: OrgId = DEFAULT_ORG, dir?: string, seeds: Partial<Record<TokenVar, string>> = env()): string | undefined {
  const file = tokenFile(org, dir);
  if (!dir && !cached.has(file)) cached.set(file, stored(file));
  const token = dir ? stored(file) : cached.get(file);
  return token ?? (seeds[TOKEN_ENV[org]]?.trim().replace(/^Bearer\s+/i, "") || undefined);
}

export function saveGenesysToken(org: OrgId, token: string, dir?: string): void {
  const file = tokenFile(org, dir), t = token.trim();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, t, { encoding: "utf8", mode: 0o600 });
  if (!dir) cached.set(file, t || null);
}

const orgFile = (dir = DIR()) => path.join(dir, "genesys-org");

/** The org the floor watched last, so a restart comes back to it. */
export function loadActiveOrg(dir?: string): OrgId {
  const id = stored(orgFile(dir));
  return isOrgId(id) ? id : DEFAULT_ORG;
}

export function saveActiveOrg(org: OrgId, dir?: string): void {
  const file = orgFile(dir);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, org);
  } catch { /* the floor still switches; a restart goes back to the default org */ }
}

/** True when `secret` matches the configured admin secret. An unset secret matches nothing. */
export function validAdminSecret(secret: string, configured = env().RTM_ADMIN_SECRET ?? ""): boolean {
  if (!configured) return false;
  const a = Buffer.from(secret), b = Buffer.from(configured);
  return a.length === b.length && timingSafeEqual(a, b);
}
