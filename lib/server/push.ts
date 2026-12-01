import webpush, { type PushSubscription } from "web-push";
import type { AlertNote, View } from "@/lib/types";
import { alertsFor } from "@/lib/alerts";
import type { EngineState } from "@/lib/engine/escalation";
import { identify } from "@/lib/engine/identity";
import { inScope } from "@/lib/engine/scope";
import { env } from "@/lib/env";
import { accessLists } from "./auth/lists";
import type { Me } from "./auth/sessions";
import type { Batch } from "./runtime";
import { bootSubscriptions, store } from "./store";
import type { NotificationSent, SavedSubscription } from "@/lib/store/store";

// Web Push: delivers nudges and escalations as system notifications, including to people
// whose browser is minimized or closed. Each browser registers a subscription for the
// person it is signed in as; the push services (Google for Chrome, Microsoft for Edge)
// relay the encrypted payload. A subscription keeps the Domain ID and the session that registered it:
// what the person sees is worked out afresh from the floor on every send, and signing out (or a session
// that ends) takes the browser's subscriptions with it.

const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = env();

/** The key browsers subscribe with, or null when push is not configured. The settings check makes it all three or none. */
export const pushKey: string | null = VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY && VAPID_SUBJECT ? VAPID_PUBLIC_KEY : null;
if (pushKey) webpush.setVapidDetails(VAPID_SUBJECT!, VAPID_PUBLIC_KEY!, VAPID_PRIVATE_KEY!);

/** A nudge is only useful in the moment: undelivered pushes are dropped after this many seconds. */
const TTL_SECONDS = 60;

/** The server posts to whatever endpoint a browser hands it, so only real push services are accepted. */
const PUSH_HOSTS = [".googleapis.com", ".notify.windows.com", ".push.services.mozilla.com", ".push.apple.com"];

interface Entry { sub: PushSubscription; domainId: string; sessionHash: string | null }
// Kept by the store (push_subscription with PostgreSQL), so a restart keeps everyone's alerts.
const g = globalThis as typeof globalThis & { __rtmPushSubs?: Map<string, Entry> };
/** Read from what the store loaded at start-up the first time it is needed. */
const subs = (): Map<string, Entry> => (g.__rtmPushSubs ??= new Map(bootSubscriptions().map(e => [e.sub.endpoint, e])));

export function parseSubscription(x: unknown): PushSubscription | null {
  const s = x as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!s || typeof s.endpoint !== "string" || typeof s.keys?.p256dh !== "string" || typeof s.keys?.auth !== "string") return null;
  let url: URL;
  try { url = new URL(s.endpoint); } catch { return null; }
  if (url.protocol !== "https:" || !PUSH_HOSTS.some(h => url.hostname.endsWith(h))) return null;
  return { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}

/** One entry per browser: re-registering moves the browser to the person now signed in, and to their session. */
export function saveSubscription(me: Me, sessionHash: string, sub: PushSubscription, userAgent?: string): void {
  const entry: SavedSubscription = {
    sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }, domainId: me.domainId, sessionHash,
    ...(userAgent && { userAgent: userAgent.slice(0, 300) }),
  };
  subs().set(sub.endpoint, entry);
  store().subscriptionSaved(entry);
}

export function removeSubscription(endpoint: string): void {
  if (subs().delete(endpoint)) store().subscriptionRemoved(endpoint);
}

/** Stop sending to these browsers. The store has already deleted them, along with the session they belonged to. */
export function forgetSubscriptions(endpoints: string[]): void {
  for (const e of endpoints) { subs().delete(e); lastNoted.delete(e); }
}

/** Each browser's last recorded delivery, so a busy floor records at most one every few minutes per browser. */
const lastNoted = new Map<string, number>();
const NOTE_EVERY_MS = 5 * 60_000;
function delivered(endpoint: string): void {
  const now = Date.now();
  if (now - (lastNoted.get(endpoint) ?? 0) < NOTE_EVERY_MS) return;
  lastNoted.set(endpoint, now);
  store().subscriptionDelivered(endpoint);
}

/** Send one alert. With `log`, the outcome is kept in notification_log: who it went to, and whether the push service took it. */
function send(sub: PushSubscription, note: AlertNote, log?: { view: View; level: NotificationSent["level"] }): void {
  const logged = (status: NotificationSent["status"]) => {
    if (log) store().notificationSent({ n: note.n, who: log.view.who, role: log.view.role, level: log.level, endpoint: sub.endpoint, status, at: new Date() });
  };
  webpush.sendNotification(sub, JSON.stringify(note), { TTL: TTL_SECONDS, urgency: "high" }).then(() => { delivered(sub.endpoint); logged("sent"); }).catch((e: { statusCode?: number }) => {
    // The browser unsubscribed or the subscription expired.
    const gone = e.statusCode === 404 || e.statusCode === 410;
    logged(gone ? "gone" : "failed");
    if (gone) removeSubscription(sub.endpoint);
  });
}

/**
 * What one subscriber gets from a batch, with the view it is for: worked out from their Domain ID on the floor now,
 * so an agent has their own nudges and a leader the call-outs in their span. null when they are not on the floor
 * or it is still starting: nothing is sent.
 */
export function notesFor(S: EngineState, entry: Entry, batch: Batch, lists: { admins: Set<string>; seniors: Set<string> }): { view: View; notes: AlertNote[] } | null {
  // No session behind it: nothing says who it belongs to, so nothing is sent (the purge removes it).
  if (entry.sessionHash === null) return null;
  const view = identify(S, entry.domainId, lists);
  if (!view || view === "starting") return null;
  const notes = alertsFor(
    view.role,
    // The same nudges the stream sends: an agent's own, none for leaders.
    view.role === "agent" ? batch.nudges.filter(n => n.agentId === view.who) : [],
    batch.toasts.flatMap(e => (e.instance && inScope(S, view, e.instance) ? [{ title: e.title, body: e.body, n: e.instance.n, team: e.instance.isFloor ? undefined : e.instance.team }] : [])),
  );
  return { view, notes };
}

/** Push what the live floor just raised to every subscriber it is in scope for. `log`: keep each delivery (a Genesys floor). */
export function pushBatch(S: EngineState, batch: Batch, log = false): void {
  if (!pushKey || !subs().size || (!batch.nudges.length && !batch.toasts.length)) return;
  const lists = accessLists();
  for (const entry of subs().values()) {
    const got = notesFor(S, entry, batch, lists);
    if (!got) continue;
    const { view, notes } = got;
    for (const note of notes) send(entry.sub, note, log ? { view, level: note.nudge ? "nudge" : S.ledger.find(r => r.n === note.n)?.stage ?? "info" } : undefined);
  }
}
