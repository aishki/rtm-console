import { describe, expect, it } from "vitest";
import { memoryStore } from "./memory";
import type { SessionRow } from "./store";

const t0 = new Date("2026-12-02T12:00:00Z");
const later = new Date(t0.getTime() + 12 * 3600_000);
const row = (hash: string, expiresAt: Date): SessionRow => ({ hash, domainId: "AG12345", name: "Test Agent", createdAt: t0, expiresAt, checkedAt: t0, pwdChangedAt: new Date("2026-11-01T00:00:00Z"), ip: "10.0.0.1", userAgent: "vitest", floor: null });

describe("memory store sessions", () => {
  it("reads a created session until it expires", async () => {
    const s = memoryStore({ dir: null });
    await s.createSession(row("a", later));
    expect(await s.readSessionRow("a", t0)).toEqual(row("a", later));
    expect(await s.readSessionRow("a", later)).toBeNull();
    expect(await s.readSessionRow("missing", t0)).toBeNull();
  });

  it("notes a check", async () => {
    const s = memoryStore({ dir: null });
    await s.createSession(row("a", later));
    const at = new Date(t0.getTime() + 300_000);
    await s.sessionChecked("a", at);
    expect((await s.readSessionRow("a", t0))?.checkedAt).toEqual(at);
    await s.sessionChecked("missing", at);
  });

  it("deletes a session", async () => {
    const s = memoryStore({ dir: null });
    await s.createSession(row("a", later));
    expect(await s.deleteSession("a")).toEqual([]);
    expect(await s.readSessionRow("a", t0)).toBeNull();
  });

  it("takes a session's push subscriptions with it, and returns their endpoints", async () => {
    const s = memoryStore({ dir: null });
    const sub = (n: string, sessionHash: string | null) => ({ sub: { endpoint: `https://fcm.googleapis.com/${n}`, keys: { p256dh: "k", auth: "a" } }, domainId: "AG12345", sessionHash });
    await s.createSession(row("a", later));
    await s.createSession(row("old", new Date(t0.getTime() - 1000)));
    s.subscriptionSaved(sub("a1", "a"));
    s.subscriptionSaved(sub("a2", "a"));
    s.subscriptionSaved(sub("o1", "old"));
    s.subscriptionSaved(sub("none", null));
    expect(await s.purgeSessions(t0)).toEqual(["https://fcm.googleapis.com/o1", "https://fcm.googleapis.com/none"]);
    expect(await s.deleteSession("a")).toEqual(["https://fcm.googleapis.com/a1", "https://fcm.googleapis.com/a2"]);
    expect(await s.deleteSession("a")).toEqual([]);
  });

  it("sweeps subscriptions with no session: a null hash and a hash with no session", async () => {
    const s = memoryStore({ dir: null });
    const sub = (n: string, sessionHash: string | null) => ({ sub: { endpoint: `https://fcm.googleapis.com/${n}`, keys: { p256dh: "k", auth: "a" } }, domainId: "AG12345", sessionHash });
    await s.createSession(row("live", later));
    s.subscriptionSaved(sub("kept", "live"));
    s.subscriptionSaved(sub("orphan", "no-such-session"));
    s.subscriptionSaved(sub("null", null));
    expect(await s.purgeSessions(t0)).toEqual(["https://fcm.googleapis.com/orphan", "https://fcm.googleapis.com/null"]);
    expect(await s.purgeSessions(t0)).toEqual([]);
    expect(await s.deleteSession("live")).toEqual(["https://fcm.googleapis.com/kept"]);
  });

  it("purges only the expired ones", async () => {
    const s = memoryStore({ dir: null });
    await s.createSession(row("old", new Date(t0.getTime() - 1000)));
    await s.createSession(row("new", later));
    expect(await s.purgeSessions(t0)).toEqual([]);
    expect(await s.readSessionRow("old", new Date(t0.getTime() - 2000))).toBeNull();
    expect(await s.readSessionRow("new", t0)).not.toBeNull();
  });

  it("keeps a session's floor choice, and clears it", async () => {
    const s = memoryStore({ dir: null });
    await s.createSession(row("a", later));
    await s.setSessionFloor("a", "gbd");
    expect((await s.readSessionRow("a", t0))?.floor).toBe("gbd");
    await s.setSessionFloor("a", "sim");
    expect((await s.readSessionRow("a", t0))?.floor).toBe("sim");
    await s.setSessionFloor("a", null);
    expect((await s.readSessionRow("a", t0))?.floor).toBeNull();
    await s.setSessionFloor("missing", "gbd");
    expect(await s.readSessionRow("missing", t0)).toBeNull();
  });
});
