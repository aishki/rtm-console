import type { AccessRole } from "@/lib/server/auth/cgsone";
import type { AccessView, HistoryRow, Person } from "@/lib/server/auth/access";

export const ROLE_LABEL: Record<AccessRole, string> = { admin: "Admin", senior: "Senior Leader", mgr: "Manager", tl: "Team Lead", agent: "Agent" };
/** The access roles, highest first (the server's ACCESS_ROLES, without importing the CGSONE client into the browser). */
export const ACCESS_ROLE_ORDER = Object.keys(ROLE_LABEL) as AccessRole[];
export const SETTINGS_NOTE = "Access is managed in server settings until CGS One is connected.";
export const LOCKED_NOTE = "Adding and removing people is limited to designated access managers. You can view the lists and history.";
export const HISTORY_UNAVAILABLE = "History is unavailable while CGS One cannot be reached.";

/** The name when known, else the Domain ID. */
export const nameOrId = (name: string | null, domainId: string) => name?.trim() || domainId;

/** Only people held in CGS One can be removed here; server-settings Admins cannot. */
export const canRemove = (p: Person, managedIn: "cgsone" | "settings") => managedIn === "cgsone" && p.source === "cgsone";

/** The role each Domain ID on the lists holds: the highest, when they are on several. */
export function heldRoles(v: Pick<AccessView, "admins" | "seniors" | "mgrs" | "tls" | "agents">): Map<string, AccessRole> {
  const held = new Map<string, AccessRole>();
  const lists: [AccessRole, Person[]][] = [["admin", v.admins], ["senior", v.seniors], ["mgr", v.mgrs], ["tl", v.tls], ["agent", v.agents]];
  for (const [role, people] of lists) for (const p of people) if (!held.has(p.domainId)) held.set(p.domainId, role);
  return held;
}

/** "2 Dec 2026 14:05", in the given time zone (the viewer's by default). */
export function whenText(iso: string, timeZone?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("year")} ${get("hour")}:${get("minute")}`;
}

/** "Ben Cruz granted Senior Leader to Cy Lim" (revoked: "removed Senior Leader from"). Names fall back to Domain IDs. */
export function historyLine(h: HistoryRow): string {
  const by = nameOrId(h.approvedByName, h.approvedBy);
  const to = nameOrId(h.targetName, h.targetDomainId);
  const role = ROLE_LABEL[h.role] ?? h.role;
  return h.action === "grant" ? `${by} granted ${role} to ${to}` : `${by} removed ${role} from ${to}`;
}
