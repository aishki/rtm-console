import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Push is switched on and the admin list set before push.ts reads the settings at import.
vi.hoisted(() => {
  process.env.VAPID_PUBLIC_KEY = "test-public-key";
  process.env.VAPID_PRIVATE_KEY = "test-private-key-0123456789";
  process.env.VAPID_SUBJECT = "mailto:ops@example.com";
  process.env.RTM_ADMIN_IDS = "AG99999";
});
vi.mock("web-push", () => {
  const webpush = { setVapidDetails: vi.fn(), sendNotification: vi.fn(async () => ({})) };
  return { default: webpush };
});

import webpush from "web-push";
import type { Team, RosterAgent, NudgeEvent, ToastEvent, Instance } from "@/lib/types";
import { createEngine } from "@/lib/engine/engine";
import { teamLines } from "@/lib/feed/teamLines";
import type { Batch } from "./runtime";
import { forgetSubscriptions, notesFor, pushBatch, saveSubscription } from "./push";
import { refreshAccess } from "./auth/access";
import { fakeCgsOne } from "./auth/cgsone.fake";
import { store } from "./store";

const ORG: Team[] = [{ team: "Team Alpha", tl: "Rina Velasco", mgr: "Ava Santiago", lob: "PAP Intake" }];
const ROSTER: RosterAgent[] = [
  { uid: "u-ann", name: "Lee, Ann - AG10001", team: "Team Alpha", state: "avail" },
  { uid: "u-bo", name: "Tan, Bo - AG10002", team: "Team Alpha", state: "avail" },
];
const LISTS = { admins: new Set(["AG99999"]), seniors: new Set(["AG88888"]), mgrs: new Set<string>(), tls: new Set<string>(), agents: new Set(["AG10001", "AG10002"]) };

function floor(roster: RosterAgent[] = ROSTER) {
  const engine = createEngine({}, { year: () => 2026 });
  engine.reset({ t: 8 * 3600 });
  if (roster.length) engine.ingest.onRoster({ org: ORG, agents: roster, people: teamLines(ORG, roster, "") });
  return engine.S;
}

const nudge = (agentId: string, n: number): NudgeEvent => ({ n, agentId, agent: "Someone", team: "Team Alpha", first: "Ann", body: "Please get back to the queue." });
const floorToast = { kind: "info", title: "Floor call-out", body: "Hold times are high", instance: { n: 7, isFloor: true, agentId: null, team: "" } as unknown as Instance } as ToastEvent;
const batch: Batch = { nudges: [nudge("u-ann", 5)], toasts: [floorToast] };

const point = (n: string) => `https://fcm.googleapis.com/fcm/send/${n}`;
const sub = (n: string) => ({ endpoint: point(n), keys: { p256dh: "k", auth: "a" } });
const me = (domainId: string) => ({ domainId, name: "Test", role: "agent" as const, who: null, org: "commercial" as const });
const sent = () => vi.mocked(webpush.sendNotification).mock.calls.map(c => ({ endpoint: (c[0] as { endpoint: string }).endpoint, note: JSON.parse(c[1] as string) as { n: number; nudge: unknown } }));
const settle = () => new Promise(r => setTimeout(r, 0));

// pushBatch reads the access groups as last read: the same people as LISTS.
beforeEach(async () => {
  vi.mocked(webpush.sendNotification).mockClear();
  await refreshAccess(fakeCgsOne({ admins: ["AG99999"], seniors: ["AG88888"], agents: ["AG10001", "AG10002"] }));
});
afterEach(() => forgetSubscriptions(["ann", "bo", "admin", "ghost"].map(point)));

describe("notesFor", () => {
  it("gives an agent their own nudge and nothing else", () => {
    const r = notesFor(floor(), { sub: sub("ann"), domainId: "AG10001", sessionHash: "s" }, batch, LISTS);
    expect(r?.view).toEqual({ role: "agent", who: "u-ann" });
    expect(r?.notes.map(n => n.n)).toEqual([5]);
    expect(notesFor(floor(), { sub: sub("bo"), domainId: "AG10002", sessionHash: "s" }, batch, LISTS)?.notes).toEqual([]);
  });
  it("gives an Admin the floor toast", () => {
    const r = notesFor(floor(), { sub: sub("admin"), domainId: "AG99999", sessionHash: "s" }, batch, LISTS);
    expect(r?.view).toEqual({ role: "admin", who: null });
    expect(r?.notes.map(n => n.n)).toEqual([7]);
  });
  it("gives a Senior Leader (who is null) the floor toast", () => {
    const r = notesFor(floor(), { sub: sub("admin"), domainId: "AG88888", sessionHash: "s" }, batch, LISTS);
    expect(r?.view).toEqual({ role: "senior", who: null });
    expect(r?.notes.map(n => n.n)).toEqual([7]);
  });
  it("sends nothing to a subscription with no session", () => {
    expect(notesFor(floor(), { sub: sub("ann"), domainId: "AG10001", sessionHash: null }, batch, LISTS)).toBeNull();
  });
  it("skips someone not on the floor, and everyone while the floor is starting", () => {
    expect(notesFor(floor(), { sub: sub("ghost"), domainId: "AG77777", sessionHash: "s" }, batch, LISTS)).toBeNull();
    expect(notesFor(floor([]), { sub: sub("ann"), domainId: "AG10001", sessionHash: "s" }, batch, LISTS)).toBeNull();
  });
});

describe("pushBatch", () => {
  it("sends a nudge to the agent it is for, and a floor toast to an Admin", async () => {
    saveSubscription(me("AG10001"), "s1", sub("ann"));
    saveSubscription(me("AG10002"), "s2", sub("bo"));
    saveSubscription(me("AG99999"), "s3", sub("admin"));
    saveSubscription(me("AG77777"), "s4", sub("ghost"));
    pushBatch(floor(), batch);
    await settle();
    expect(sent()).toEqual([
      { endpoint: point("ann"), note: expect.objectContaining({ n: 5 }) },
      { endpoint: point("admin"), note: expect.objectContaining({ n: 7 }) },
    ]);
  });

  it("sends nothing to a browser that was forgotten", async () => {
    saveSubscription(me("AG10001"), "s1", sub("ann"));
    saveSubscription(me("AG99999"), "s3", sub("admin"));
    forgetSubscriptions([point("ann"), point("admin")]);
    pushBatch(floor(), batch);
    await settle();
    expect(sent()).toEqual([]);
  });

  it("notes a delivery once, until the browser is forgotten", async () => {
    const noted = vi.spyOn(store(), "subscriptionDelivered");
    saveSubscription(me("AG10001"), "s1", sub("ann"));
    pushBatch(floor(), batch);
    await settle();
    pushBatch(floor(), batch);
    await settle();
    expect(noted).toHaveBeenCalledTimes(1);
    forgetSubscriptions([point("ann")]);
    saveSubscription(me("AG10001"), "s1", sub("ann"));
    pushBatch(floor(), batch);
    await settle();
    expect(noted).toHaveBeenCalledTimes(2);
    noted.mockRestore();
  });

  it("sends nothing while the floor is starting", async () => {
    saveSubscription(me("AG10001"), "s1", sub("ann"));
    pushBatch(floor([]), batch);
    await settle();
    expect(sent()).toEqual([]);
  });

  it("logs each delivery with the view worked out now", async () => {
    const log = vi.spyOn(store(), "notificationSent");
    saveSubscription(me("AG10001"), "s1", sub("ann"));
    pushBatch(floor(), batch, true);
    await settle();
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ n: 5, who: "u-ann", role: "agent", level: "nudge", endpoint: point("ann"), status: "sent" }));
    log.mockRestore();
  });
});
