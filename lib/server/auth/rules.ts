// Same lockout as cgsone (lib/auth/loginOtpRules.js): 10 wrong passwords in a row lock for 15 minutes.
export const MAX_FAILURES = 10;
export const LOCK_MS = 15 * 60_000;
