import { normalizeDomainId } from "./domainId";
import type { Associate, CgsAuth, Credential, LoginEvent, Throttle } from "./cgsauth";

export interface FakeSeed {
  associates?: Associate[];
  credentials?: Record<string, Credential>;
  throttles?: Record<string, Throttle>;
}

export type FakeCgsAuth = CgsAuth & {
  events: LoginEvent[];
  throttles: Map<string, Throttle>;
  /** Make every call fail, as when CGSAuth is unreachable. */
  down: boolean;
  /** Make only lock() fail, as when the lock write times out. */
  lockFails: boolean;
};

/** An in-memory CGSAuth for tests. Mirrors the real one's Domain ID checks, lockout and audit behaviour. */
export function fakeCgsAuth(seed: FakeSeed = {}): FakeCgsAuth {
  const associates = new Map((seed.associates ?? []).map(a => [a.domainId, a]));
  const credentials = new Map(Object.entries(seed.credentials ?? {}));
  const throttles = new Map(Object.entries(seed.throttles ?? {}).map(([k, v]) => [k, { ...v }]));
  const events: LoginEvent[] = [];
  const check = () => { if (fake.down) throw new Error("CGSAuth is down"); };
  const need = (raw: string) => {
    const id = normalizeDomainId(raw);
    if (!id) throw new Error("invalid Domain ID");
    return id;
  };

  const fake: FakeCgsAuth = {
    events,
    throttles,
    down: false,
    lockFails: false,
    async associate(raw) { check(); const id = normalizeDomainId(raw); return id ? associates.get(id) ?? null : null; },
    async credential(raw) { check(); const id = normalizeDomainId(raw); return id ? credentials.get(id) ?? null : null; },
    async throttle(raw) {
      check();
      const id = normalizeDomainId(raw);
      const t = id ? throttles.get(id) : undefined;
      return t ? { ...t } : null;
    },
    async addFailure(raw) {
      check();
      const id = need(raw);
      const t = throttles.get(id) ?? { passwordFailures: 0, lockedUntil: null };
      t.passwordFailures += 1;
      throttles.set(id, t);
      return t.passwordFailures;
    },
    async lock(raw, until) {
      check();
      if (fake.lockFails) throw new Error("lock write failed");
      throttles.set(need(raw), { lockedUntil: until, passwordFailures: 0 });
    },
    async clearFailures(raw) {
      check();
      const t = throttles.get(need(raw));
      if (t) { t.passwordFailures = 0; t.lockedUntil = null; }
    },
    async audit(e) { check(); events.push({ ...e, domainId: need(e.domainId) }); },
  };
  return fake;
}
