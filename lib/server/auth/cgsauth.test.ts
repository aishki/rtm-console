import { afterEach, describe, expect, it, vi } from "vitest";
import { parseThrottle, standingOf } from "./cgsauth";
import { fakeCgsAuth } from "./cgsauth.fake";

afterEach(() => vi.restoreAllMocks());

describe("parseThrottle", () => {
  it("is null when there is no row", () => {
    expect(parseThrottle(null)).toBeNull();
    expect(parseThrottle(undefined)).toBeNull();
  });

  it("reads a lock time given as a Date, a number or an ISO string", () => {
    const d = new Date("2030-01-01T00:00:00Z");
    expect(parseThrottle({ passwordFailures: 2, lockedUntil: d })).toEqual({ passwordFailures: 2, lockedUntil: d });
    expect(parseThrottle({ lockedUntil: d.getTime() })?.lockedUntil).toEqual(d);
    expect(parseThrottle({ lockedUntil: d.toISOString() })?.lockedUntil).toEqual(d);
  });

  it("treats missing or null fields as no failures and no lock", () => {
    expect(parseThrottle({})).toEqual({ passwordFailures: 0, lockedUntil: null });
    expect(parseThrottle({ lockedUntil: null })).toEqual({ passwordFailures: 0, lockedUntil: null });
  });

  it("fails closed on an unreadable lock time or failure count", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const t = parseThrottle({ passwordFailures: "lots", lockedUntil: "not a date" });
    expect(t?.passwordFailures).toBe(10);
    expect(t!.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 1e12);
    expect(parseThrottle({ passwordFailures: NaN })?.passwordFailures).toBe(10);
    expect(parseThrottle({ lockedUntil: {} })?.lockedUntil).not.toBeNull();
  });
});

describe("fakeCgsAuth Domain ID checks", () => {
  it("normalises, and rejects what is not a Domain ID", async () => {
    const f = fakeCgsAuth({ associates: [{ domainId: "AG12345", firstName: "A", lastName: "B" }] });
    expect((await f.associate(" ag12345\n"))?.domainId).toBe("AG12345");
    expect(await f.associate("nope")).toBeNull();
    await expect(f.addFailure("nope")).rejects.toThrow("invalid Domain ID");
    await expect(f.lock("nope", new Date())).rejects.toThrow("invalid Domain ID");
    await expect(f.clearFailures("nope")).rejects.toThrow("invalid Domain ID");
    await expect(f.audit({ domainId: "nope", outcome: "success", ip: "", userAgent: "" })).rejects.toThrow("invalid Domain ID");
    expect(await f.addFailure("ag12345")).toBe(1);
  });
});

describe("the roster", () => {
  it("reads standing from status, active and disabled", () => {
    expect(standingOf({ status: "Active", active: true, disabled: false })).toBe("active");
    expect(standingOf({ active: true })).toBe("active");
    expect(standingOf({ status: "On Leave", active: true })).toBe("leave");
    expect(standingOf({ status: "Terminated", active: false, disabled: true })).toBe("terminated");
    expect(standingOf({ status: " terminated", active: true })).toBe("terminated");
    expect(standingOf({ status: "On Leave", active: true, disabled: true })).toBe("inactive");
    expect(standingOf({ status: "Active", active: false })).toBe("inactive");
    expect(standingOf({})).toBe("inactive");
  });
});
