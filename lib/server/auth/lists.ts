import { accessCopy } from "./access";
import { fallbackAdmins } from "./fallback";

export { fallbackAdmins };

/**
 * Who signs in as Admin or Senior Leader whatever the floor says (the CGSONE groups as last read, plus the fallback Admins),
 * and who may use "View as" (rtmdevs, whatever their role).
 */
export const accessLists = () => {
  const copy = accessCopy();
  return { admins: new Set([...copy.admins, ...fallbackAdmins()]), seniors: new Set(copy.seniors), devs: new Set(copy.devs) };
};
