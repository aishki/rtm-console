// Pure helpers for the sign-in screen and the console's "not let in" states. No browser APIs here.

/** The design's Domain ID length: two letters and five digits (AG12345). */
export const DOMAIN_ID_LENGTH = 7;

/** What the Domain ID boxes hold: letters upper-cased, digits kept, everything else (spaces, newlines, dashes) dropped. */
export const domainIdChars = (raw: string): string => raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, DOMAIN_ID_LENGTH);

/** The shape CGSAuth accepts (cgsone's domainIdSchema). */
export const looksLikeDomainId = (id: string): boolean => /^[A-Z]{2}\d{5}$/.test(id);

// The server's texts (lib/server/auth/sessions.ts, kept equal by signIn.test.ts). Other 403s and 503s are ordinary refusals.
const NO_ACCESS = "You do not have access to this floor.";
const NOT_CONNECTED = "This org is not connected yet.";
const STARTING = "The console is starting. Try again in a minute.";

/** Signed in but not let onto the floor: "no-access" (403) "starting" (503, the floor is still loading) or "not-connected" (503, the viewed org has no token). */
export type DeniedKind = "no-access" | "starting" | "not-connected";

export function deniedOf(status: number, error: unknown): DeniedKind | null {
  if (status === 403 && error === NO_ACCESS) return "no-access";
  if (status === 503 && error === STARTING) return "starting";
  if (status === 503 && error === NOT_CONNECTED) return "not-connected";
  return null;
}

export const DENIED_TEXT: Record<DeniedKind, string> = { "no-access": NO_ACCESS, starting: STARTING, "not-connected": NOT_CONNECTED };
