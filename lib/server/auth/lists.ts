import type { AccessLists } from "@/lib/engine/identity";
import { accessCopy } from "./access";
import { fallbackAdmins } from "./fallback";

export { fallbackAdmins };

/**
 * Who may sign in, and as what: the five access groups as last read from CGSONE (the group sets the role), plus the fallback
 * Admins; and who may use "View as" and the Access screen (rtmdevs, whatever their role).
 */
export const accessLists = (): AccessLists & { devs: Set<string> } => {
  const copy = accessCopy();
  return {
    admins: new Set([...copy.admins, ...fallbackAdmins()]), seniors: new Set(copy.seniors),
    mgrs: new Set(copy.mgrs), tls: new Set(copy.tls), agents: new Set(copy.agents), devs: new Set(copy.devs),
  };
};
