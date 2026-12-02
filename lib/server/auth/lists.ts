import { env, idList } from "@/lib/env";
import { accessCopy } from "./access";

/** Admins from RTM_ADMIN_IDS: the emergency fallback, always Admins (also before the first CGSONE read, and while it is unset). */
export const fallbackAdmins = (): Set<string> => idList(env().RTM_ADMIN_IDS);

/** Who signs in as Admin or Senior Leader whatever the floor says: the CGSONE groups as last read, plus the fallback Admins. */
export const accessLists = () => {
  const copy = accessCopy();
  return { admins: new Set([...copy.admins, ...fallbackAdmins()]), seniors: new Set(copy.seniors) };
};
