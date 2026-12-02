import { env, idList } from "@/lib/env";

/**
 * Who may add and remove Admins and Senior Leaders on the Access screen. Unlocked (RTM_ACCESS_LOCKED unset or "false"):
 * every Admin. Locked ("true"): only Admins whose Domain ID is in RTM_ACCESS_MANAGERS; with none named, nobody.
 * Everyone else may still open the screen and see the lists and history.
 */
export const accessLock = (): { locked: boolean; managers: Set<string> } => ({
  locked: env().RTM_ACCESS_LOCKED === "true",
  managers: idList(env().RTM_ACCESS_MANAGERS),
});
