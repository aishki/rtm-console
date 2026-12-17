// How many browser streams this process has open, and how many bytes it has sent them, for the Developer area. On
// globalThis: the stream route and the status route are separate bundles.
//
// The bytes are what the stream wrote, before any compression on the way out. On CGSPH this is most of the server's
// data out to the internet, which AWS bills by the gigabyte (the December 2026 cost spike). Kept in memory: a restart
// starts the count again.

/** Days of byte counts kept, Eastern calendar days, newest last. */
export const SENT_DAYS = 7;

interface Counts { open: number; opened: number; sent: { day: string; bytes: number }[] }
const g = globalThis as typeof globalThis & { __rtmStreams?: Counts };
const counts = (g.__rtmStreams ??= { open: 0, opened: 0, sent: [] });
counts.sent ??= [];

const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
/** The Eastern calendar day of a time, as YYYY-MM-DD. */
export const etDay = (at: Date): string => dayFmt.format(at);

/** A stream opened. Returns the function to call once, when it closes. */
export function streamOpened(): () => void {
  counts.open++;
  counts.opened++;
  let done = false;
  return () => { if (!done) { done = true; counts.open--; } };
}

/** The stream wrote this many bytes to a browser. */
export function streamSent(bytes: number, at: Date = new Date()): void {
  const day = etDay(at);
  const last = counts.sent[counts.sent.length - 1];
  if (last?.day === day) { last.bytes += bytes; return; }
  counts.sent.push({ day, bytes });
  if (counts.sent.length > SENT_DAYS) counts.sent.splice(0, counts.sent.length - SENT_DAYS);
}

/** Streams open now, opened since start-up, and bytes sent per Eastern day (days with nothing sent are left out). */
export const streamCounts = (): { open: number; opened: number; sent: { day: string; bytes: number }[] } =>
  ({ open: counts.open, opened: counts.opened, sent: counts.sent.map(d => ({ ...d })) });
