import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncAlerts } from "./alerts";
import { connect, denied, loadFloor, resetAlertSyncForTests, disconnect, useConsole } from "./store";

vi.mock("./alerts", () => ({
  syncAlerts: vi.fn(async () => {}),
  pauseAlerts: vi.fn(async () => {}),
  alertWhileHidden: vi.fn(),
}));

afterEach(() => {
  disconnect();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("denied", () => {
  it("asks again after 15 seconds while the floor is starting", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => Response.json({ error: "The console is starting. Try again in a minute." }, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    denied("starting");
    expect(useConsole.getState().status).toBe("starting");
    await vi.advanceTimersByTimeAsync(14_999);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledWith("/api/session");
  });

  it("asks again after a minute when the person is not on the floor", async () => {
    vi.useFakeTimers();
    // Still not on the floor: answered the same, so it keeps waiting.
    const fetch = vi.fn(async () => Response.json({ error: "You do not have access to this floor." }, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    denied("no-access");
    expect(useConsole.getState().status).toBe("no-access");
    await vi.advanceTimersByTimeAsync(59_999);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(useConsole.getState().status).toBe("no-access");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("alerts on connect", () => {
  async function open() {
    const opened: FakeEventSource[] = [];
    class FakeEventSource {
      static CLOSED = 2;
      onmessage: ((e: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      readyState = 1;
      constructor() { opened.push(this); }
      close() {}
    }
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
    await connect();
    const init = { type: "init", t: 0, mode: "live", nudges: [], toasts: [], view: { role: "Admin" }, people: null, me: null, feed: "gencloud", realNames: false, genesysOrg: null, floor: "commercial", orgs: [], canPrivateFloors: false, cueAgent: null, canCue: false };
    return () => opened[0].onmessage!({ data: JSON.stringify(init) });
  }

  beforeEach(() => {
    resetAlertSyncForTests();
    vi.mocked(syncAlerts).mockReset().mockResolvedValue(undefined);
  });

  it("syncs alerts on the first snapshot only", async () => {
    const send = await open();
    send();
    send();
    expect(syncAlerts).toHaveBeenCalledTimes(1);
  });

  it("syncs again on the next snapshot when the first sync failed", async () => {
    vi.mocked(syncAlerts).mockRejectedValueOnce(new Error("service worker not ready"));
    const send = await open();
    send();
    await vi.waitFor(() => expect(syncAlerts).toHaveBeenCalledTimes(1));
    await new Promise(r => setTimeout(r, 0));
    send();
    expect(syncAlerts).toHaveBeenCalledTimes(2);
  });

  it("does not sync again after a sync that worked", async () => {
    const send = await open();
    send();
    await new Promise(r => setTimeout(r, 0));
    send();
    expect(syncAlerts).toHaveBeenCalledTimes(1);
  });
});

describe("loading a floor", () => {
  let opened: { onmessage: ((e: { data: string }) => void) | null }[] = [];
  const init = (floor: string) => ({ type: "init", t: 0, mode: "live", nudges: [], toasts: [], view: { role: "admin", who: null }, people: null, me: null, feed: "gencloud", realNames: false, genesysOrg: floor, floor, orgs: [], canPrivateFloors: false, cueAgent: null, canCue: false });
  beforeEach(() => {
    opened = [];
    class FakeEventSource {
      static CLOSED = 2;
      onmessage: ((e: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      readyState = 1;
      constructor() { opened.push(this); }
      close() {}
    }
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
  });

  it("shows the new floor as loading until its first snapshot, not the old floor's data", async () => {
    await connect();
    opened[0].onmessage!({ data: JSON.stringify(init("commercial")) });
    expect(useConsole.getState().status).toBe("ready");

    const loading = loadFloor("gbd");
    expect(useConsole.getState()).toMatchObject({ status: "connecting", loadingFloor: "gbd" });
    await loading;
    expect(useConsole.getState().status).toBe("connecting");

    opened[1].onmessage!({ data: JSON.stringify(init("gbd")) });
    expect(useConsole.getState()).toMatchObject({ status: "ready", loadingFloor: null, floor: "gbd" });
  });

  it("forgets the floor it was loading when that floor turns the person away", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "The console is starting. Try again in a minute." }, { status: 503 })));
    await loadFloor("specialty");
    expect(useConsole.getState()).toMatchObject({ status: "starting", loadingFloor: null });
  });
});
