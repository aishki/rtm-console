import { cgsOne, type CgsOne } from "./cgsone";

// The Admins and Senior Leaders as last read from CGSONE, kept in memory so every sign-in and request stays synchronous.
// On globalThis: instrumentation (boot) and route bundles load separate copies of this module.
interface AccessState {
  admins: Set<string>;
  seniors: Set<string>;
  loadedAt: Date | null;
  timer?: ReturnType<typeof setInterval>;
  /** True while the last successful read had both groups empty (so the warning is logged on change only). */
  empty?: boolean;
}
const g = globalThis as unknown as { __accessCopy?: AccessState };
const state = (): AccessState => (g.__accessCopy ??= { admins: new Set(), seniors: new Set(), loadedAt: null });

export const REFRESH_MS = 60_000;
export const FIRST_READ_MS = 5_000;

export const accessCopy = (): { admins: Set<string>; seniors: Set<string>; loadedAt: Date | null } => {
  const s = state();
  return { admins: s.admins, seniors: s.seniors, loadedAt: s.loadedAt };
};

/** Reads both groups. On success replaces the copy and returns true; on failure logs, keeps the last good copy and returns false. */
export async function refreshAccess(cgs: CgsOne | null = cgsOne()): Promise<boolean> {
  if (!cgs) return false;
  try {
    const { admins, seniors } = await cgs.members();
    const s = state();
    s.admins = new Set(admins);
    s.seniors = new Set(seniors);
    s.loadedAt = new Date();
    const empty = admins.length === 0 && seniors.length === 0;
    if (empty && !s.empty) {
      console.warn("CGSONE access read succeeded but groups rtmadmins and rtmseniors are both empty; check the group names and collection if this is not a first deploy");
    }
    s.empty = empty;
    return true;
  } catch (e) {
    console.error("Reading the access groups from CGSONE failed; keeping the last good copy:", e instanceof Error ? e.message : String(e));
    return false;
  }
}

/** Awaits the first read (at most 5 s), then refreshes every minute. Safe to call twice. */
export async function startAccessRefresh(): Promise<void> {
  const s = state();
  if (s.timer) return;
  s.timer = setInterval(() => void refreshAccess(), REFRESH_MS);
  s.timer.unref?.();
  let wait: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>(resolve => { wait = setTimeout(resolve, FIRST_READ_MS); });
  try {
    await Promise.race([refreshAccess(), limit]);
  } finally {
    clearTimeout(wait);
  }
}
