import type { TokenLife } from "@/lib/server/tokenStore";

/** How long a token lived, in ms: from when it was pasted to when Genesys first refused it. */
export const lifeMs = (l: TokenLife): number => Date.parse(l.expiredAt) - Date.parse(l.savedAt);

/** The shortest, middle and longest lives of an org's past tokens; null with none to go on. */
export function lifeStats(lives: TokenLife[]): { count: number; shortest: number; median: number; longest: number } | null {
  const ms = lives.map(lifeMs).filter(n => n > 0).sort((a, b) => a - b);
  if (!ms.length) return null;
  const mid = ms.length >> 1;
  return { count: ms.length, shortest: ms[0], median: ms.length % 2 ? ms[mid] : Math.round((ms[mid - 1] + ms[mid]) / 2), longest: ms[ms.length - 1] };
}

/**
 * When the current token is likely to expire: its paste time plus the shortest life seen, so a replacement planned for
 * then is never late by the past's measure. Null when it was not pasted here, has expired, or there is no past to go on.
 */
export function expectedExpiry(savedAt: string | null, expiredAt: string | null, lives: TokenLife[]): string | null {
  const st = lifeStats(lives);
  if (!savedAt || expiredAt || !st) return null;
  return new Date(Date.parse(savedAt) + st.shortest).toISOString();
}
