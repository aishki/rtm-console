import { describe, expect, it } from "vitest";
import { expectedExpiry, lifeStats } from "./tokenLives";

const H = 3_600_000;
const life = (savedAt: string, hours: number) => ({ savedAt, expiredAt: new Date(Date.parse(savedAt) + hours * H).toISOString(), tokenUser: null });

describe("token lives", () => {
  it("gives the shortest, middle and longest life", () => {
    expect(lifeStats([])).toBeNull();
    expect(lifeStats([life("2026-12-01T00:00:00Z", 24), life("2026-12-02T00:00:00Z", 20), life("2026-12-03T00:00:00Z", 30)]))
      .toEqual({ count: 3, shortest: 20 * H, median: 24 * H, longest: 30 * H });
    expect(lifeStats([life("2026-12-01T00:00:00Z", 20), life("2026-12-02T00:00:00Z", 24)])?.median).toBe(22 * H);
  });

  it("expects the current token to die after the shortest life, and not once it has", () => {
    const lives = [life("2026-12-01T00:00:00Z", 24), life("2026-12-02T00:00:00Z", 20)];
    expect(expectedExpiry("2026-12-18T09:00:00Z", null, lives)).toBe("2026-12-19T05:00:00.000Z");
    expect(expectedExpiry("2026-12-18T09:00:00Z", "2026-12-19T04:00:00Z", lives)).toBeNull();
    expect(expectedExpiry(null, null, lives)).toBeNull();
    expect(expectedExpiry("2026-12-18T09:00:00Z", null, [])).toBeNull();
  });
});
