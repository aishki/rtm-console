import { PERMS } from "@/lib/engine/scope";
import type { Role } from "@/lib/types";
import { TABS } from "@/lib/ui/palette";

/**
 * Where to go after signing in: a path on this site only. Parsed as a URL rather than checked by
 * prefix, because browsers drop tabs and newlines from URLs ("/\t/evil" becomes "//evil").
 */
export function safeNext(next: unknown): string {
  if (typeof next !== "string" || !next.startsWith("/") || /[\u0000-\u001f\\]/.test(next)) return "/console";
  try {
    const u = new URL(next, "http://local.invalid");
    return u.origin === "http://local.invalid" ? u.pathname + u.search + u.hash : "/console";
  } catch { return "/console"; }
}

/** After sign-in: the page asked for, else the first tab the role has (an agent's is My View). */
export function landingFor(next: string | undefined, role: Role): string {
  if (next !== undefined) return safeNext(next);
  return TABS.find(t => t.id === PERMS[role].tabs[0])?.href ?? "/console";
}
