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
};

/** An in-memory CGSAuth for tests. Mirrors the real one's lockout and audit behaviour. */
export function fakeCgsAuth(seed: FakeSeed = {}): FakeCgsAuth {
  const associates = new Map((seed.associates ?? []).map(a => [a.domainId, a]));
  const credentials = new Map(Object.entries(seed.credentials ?? {}));
  const throttles = new Map(Object.entries(seed.throttles ?? {}).map(([k, v]) => [k, { ...v }]));
  const events: LoginEvent[] = [];
  const check = () => { if (fake.down) throw new Error("CGSAuth is down"); };

  const fake: FakeCgsAuth = {
    events,
    throttles,
    down: false,
    async associate(id) { check(); return associates.get(id) ?? null; },
    async credential(id) { check(); return credentials.get(id) ?? null; },
    async throttle(id) { check(); const t = throttles.get(id); return t ? { ...t } : null; },
    async addFailure(id) {
      check();
      const t = throttles.get(id) ?? { passwordFailures: 0, lockedUntil: null };
      t.passwordFailures += 1;
      throttles.set(id, t);
      return t.passwordFailures;
    },
    async lock(id, until) {
      check();
      const t = throttles.get(id);
      if (t) { t.lockedUntil = until; t.passwordFailures = 0; }
    },
    async clearFailures(id) {
      check();
      const t = throttles.get(id);
      if (t) { t.passwordFailures = 0; t.lockedUntil = null; }
    },
    async audit(e) { check(); events.push({ ...e }); },
  };
  return fake;
}
