import { afterEach, describe, expect, it, vi } from "vitest";
import { denied, disconnect, useConsole } from "./store";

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
