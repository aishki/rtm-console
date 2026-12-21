/**
 * A length of time in months, days and hours (a month counts as 30 days), the largest three that apply: "2 mo 3 d 4 h",
 * "3 d 0 h", "4 h 12 min", "12 min", "45 s".
 */
export function span(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  const h = Math.floor(s / 3600), d = Math.floor(h / 24), mo = Math.floor(d / 30);
  if (d < 1) return `${h} h ${Math.floor((s % 3600) / 60)} min`;
  if (mo < 1) return `${d} d ${h % 24} h`;
  return `${mo} mo ${d % 30} d ${h % 24} h`;
}

/** How long ago `iso` was, as `span` writes it. */
export const ago = (iso: string, now = Date.now()): string => span(now - new Date(iso).getTime());
