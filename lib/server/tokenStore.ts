import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { DEFAULT_ORG, type OrgId } from "@/lib/orgs";
import { env } from "@/lib/env";

// Each org's Genesys bearer token, as an admin pasted it on /admin/token, and which org the
// floor watches. Kept on this machine so they outlive a restart; the folder is gitignored.
// An org's env variable (TOKEN_ENV) only seeds it until a token is pasted. The token is never logged.

// turbopackIgnore: read at run time only. The build must not trace .rtm/, whose files can be unreadable to the user who builds.
const DIR = () => path.join(/* turbopackIgnore: true */ process.cwd(), ".rtm");

/** The env variable that seeds each org's token. */
type TokenVar = "GENESYS_TOKEN" | "GBD_TOKEN" | "SPECIALTY_TOKEN" | "INGENIO_TOKEN" | "CAREMORE_TOKEN";
export const TOKEN_ENV: Record<OrgId, TokenVar> = {
  commercial: "GENESYS_TOKEN", gbd: "GBD_TOKEN", specialty: "SPECIALTY_TOKEN", ingenio: "INGENIO_TOKEN", caremore: "CAREMORE_TOKEN",
};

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

/**
 * What is known about an org's token besides the token itself, kept beside it (never the token). `savedBy`: who pasted it
 * in RTM, null when nobody was signed in. `tokenUser`, `genesysOrg`: whose Genesys account the token is, as Genesys named
 * it. `lastHeardAt`: the last time the org's feed answered, so it outlives a restart. `expiredAt`: when Genesys first
 * refused this token (401), null while it works. `lives`: past pasted tokens, oldest first, for the pattern of how long one
 * lasts (at most MAX_LIVES). ISO 8601 times.
 */
export interface TokenMeta {
  savedAt: string | null;
  savedBy: { domainId: string; name: string } | null;
  tokenUser: string | null;
  genesysOrg: string | null;
  lastHeardAt: string | null;
  expiredAt: string | null;
  lives: TokenLife[];
}
/** One pasted token, from when it was saved to when Genesys first refused it. */
export interface TokenLife { savedAt: string; expiredAt: string; tokenUser: string | null }
export const MAX_LIVES = 20;
const EMPTY_META: TokenMeta = { savedAt: null, savedBy: null, tokenUser: null, genesysOrg: null, lastHeardAt: null, expiredAt: null, lives: [] };

export const metaFile = (org: OrgId, dir = DIR()): string => `${tokenFile(org, dir)}.meta.json`;

const gm = globalThis as typeof globalThis & { __rtmTokenMeta?: Map<string, TokenMeta>; __rtmHeardWritten?: Map<string, number> };
const metas = (gm.__rtmTokenMeta ??= new Map<string, TokenMeta>());
const heardWritten = (gm.__rtmHeardWritten ??= new Map<string, number>());

/** An org's token facts: from memory, else its file; all null when nothing was ever kept. */
export function tokenMeta(org: OrgId, dir?: string): TokenMeta {
  const file = metaFile(org, dir);
  const hit = !dir && metas.get(file);
  if (hit) return hit;
  let m: TokenMeta = EMPTY_META;
  try { m = { ...EMPTY_META, ...(JSON.parse(readFileSync(file, "utf8")) as Partial<TokenMeta>) }; } catch { /* none kept yet */ }
  if (!dir) metas.set(file, m);
  return m;
}

function writeMeta(org: OrgId, m: TokenMeta, dir?: string): void {
  const file = metaFile(org, dir);
  if (!dir) metas.set(file, m);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(m), { encoding: "utf8", mode: 0o600 });
  } catch (e) {
    console.warn(`Could not keep the ${org} token's details: ${e instanceof Error ? e.message : "unknown error"}`);
  }
}

/** How often, at most, the last-heard time is written to disk (it is kept in memory every second). */
export const HEARD_WRITE_MS = 60_000;

/**
 * The org's feed answered at `at`. Written to disk at most once a minute; a restart loses under a minute of it. Heard
 * again after a refusal with no new token, the refusal was not the token dying: it is taken back, at once.
 */
export function noteHeard(org: OrgId, at = new Date(), dir?: string): void {
  const was = tokenMeta(org, dir);
  const m = { ...was, lastHeardAt: at.toISOString() };
  const key = metaFile(org, dir);
  if (was.expiredAt && at.getTime() > Date.parse(was.expiredAt)) {
    const last = was.lives[was.lives.length - 1];
    writeMeta(org, { ...m, expiredAt: null, lives: last?.expiredAt === was.expiredAt ? was.lives.slice(0, -1) : was.lives }, dir);
    heardWritten.set(key, at.getTime());
    return;
  }
  if (at.getTime() - (heardWritten.get(key) ?? 0) >= HEARD_WRITE_MS) {
    heardWritten.set(key, at.getTime());
    writeMeta(org, m, dir);
  } else if (!dir) metas.set(key, m);
}

/**
 * Genesys refused the org's token at `at` (401). The first refusal is its expiry; later ones change nothing. A pasted
 * token's life (saved to expired) is added to `lives`, the oldest dropped past MAX_LIVES. Written at once.
 */
export function noteExpired(org: OrgId, at = new Date(), dir?: string): void {
  const m = tokenMeta(org, dir);
  if (m.expiredAt) return;
  const expiredAt = at.toISOString();
  const lives = m.savedAt ? [...m.lives, { savedAt: m.savedAt, expiredAt, tokenUser: m.tokenUser }].slice(-MAX_LIVES) : m.lives;
  writeMeta(org, { ...m, expiredAt, lives }, dir);
}

export function saveGenesysToken(
  org: OrgId, token: string, dir?: string,
  details: Pick<TokenMeta, "savedBy" | "tokenUser" | "genesysOrg"> = { savedBy: null, tokenUser: null, genesysOrg: null },
  now = new Date(),
): void {
  const file = tokenFile(org, dir), t = token.trim();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, t, { encoding: "utf8", mode: 0o600 });
  if (!dir) cached.set(file, t || null);
  writeMeta(org, { ...tokenMeta(org, dir), ...details, savedAt: now.toISOString(), expiredAt: null }, dir);
}

/** True when `secret` matches the configured admin secret. An unset secret matches nothing. */
export function validAdminSecret(secret: string, configured = env().RTM_ADMIN_SECRET ?? ""): boolean {
  if (!configured) return false;
  const a = Buffer.from(secret), b = Buffer.from(configured);
  return a.length === b.length && timingSafeEqual(a, b);
}
