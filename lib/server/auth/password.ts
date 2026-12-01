import bcrypt from "bcryptjs";
import type { Associate, CgsAuth, LoginEvent } from "./cgsauth";
import { normalizeDomainId } from "./domainId";
import { LOCK_MS, MAX_FAILURES } from "./rules";

export { MAX_FAILURES, LOCK_MS };

// Compared against when a Domain ID has no credential, so unknown IDs cost the same time as wrong passwords.
const DUMMY_HASH = "$2a$10$AUPN2PR4rIjPzY3cqxIxuOi8KkGa2wMa0F09U2znbJidfxh/12ju.";

export type PasswordResult =
  | { ok: true; associate: Associate; passwordChangedAt: Date | null }
  | { ok: false; reason: "unknown" | "wrong" | "locked" | "temporary"; minutes?: number };

/**
 * Checks a normalised Domain ID and password against CGSAuth, in the order of cgsone's `authorizeWithPassword`.
 * Audit writes are best effort; any other CGSAuth failure propagates so the caller can answer 503.
 */
export async function verifyPassword(
  cgs: CgsAuth,
  domainId: string,
  password: string,
  meta: { ip: string; userAgent: string },
  now: Date = new Date(),
): Promise<PasswordResult> {
  if (normalizeDomainId(domainId) !== domainId) return { ok: false, reason: "unknown" };

  const audit = async (outcome: LoginEvent["outcome"]) => {
    try {
      await cgs.audit({ domainId, outcome, ip: meta.ip, userAgent: meta.userAgent });
    } catch (e) {
      console.error(`CGSAuth audit failed (${outcome}): ${e instanceof Error ? e.message : "unknown error"}`);
    }
  };

  // Both are read for every ID so unknown and known IDs cost the same.
  const [credential, throttle] = await Promise.all([cgs.credential(domainId), cgs.throttle(domainId)]);
  const lockedUntil = credential ? throttle?.lockedUntil : null;
  if (lockedUntil && lockedUntil.getTime() > now.getTime()) {
    await audit("password_locked");
    const minutes = Math.ceil((lockedUntil.getTime() - now.getTime()) / 60000);
    return { ok: false, reason: "locked", minutes: Math.min(minutes, LOCK_MS / 60000) };
  }

  const matches = await bcrypt.compare(password, credential?.hash ?? DUMMY_HASH);
  if (!credential) return { ok: false, reason: "unknown" };

  if (!matches) {
    await audit("bad_password");
    if ((await cgs.addFailure(domainId)) >= MAX_FAILURES) {
      await cgs.lock(domainId, new Date(now.getTime() + LOCK_MS));
      return { ok: false, reason: "locked", minutes: LOCK_MS / 60000 };
    }
    return { ok: false, reason: "wrong" };
  }

  const associate = await cgs.associate(domainId);
  if (!associate) return { ok: false, reason: "unknown" };

  await cgs.clearFailures(domainId);
  if (credential.mustChangePassword) return { ok: false, reason: "temporary" };
  await audit("success");
  return { ok: true, associate, passwordChangedAt: credential.passwordChangedAt };
}
