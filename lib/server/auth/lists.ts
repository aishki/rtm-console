import { env, idList } from "@/lib/env";

/** Who signs in as Admin or Senior Manager whatever the floor says (RTM_ADMIN_IDS, RTM_SENIOR_IDS). */
export const accessLists = () => ({ admins: idList(env().RTM_ADMIN_IDS), seniors: idList(env().RTM_SENIOR_IDS) });
