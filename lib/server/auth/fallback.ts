import { env, idList } from "@/lib/env";

/** Admins from RTM_ADMIN_IDS: the emergency fallback, always Admins (also before the first CGSONE read, and while it is unset). */
export const fallbackAdmins = (): Set<string> => idList(env().RTM_ADMIN_IDS);
