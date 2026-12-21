import { describe, expect, it } from "vitest";
import { ago } from "./ago";

describe("ago", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  const before = (s: number) => new Date(now - s * 1000).toISOString();
  it("says seconds, minutes, hours, then days and hours, then months, days and hours", () => {
    expect(ago(before(45), now)).toBe("45 s");
    expect(ago(before(12 * 60), now)).toBe("12 min");
    expect(ago(before(4 * 3600 + 12 * 60), now)).toBe("4 h 12 min");
    expect(ago(before(3 * 86400 + 5 * 3600), now)).toBe("3 d 5 h");
    expect(ago(before(65 * 86400 + 4 * 3600), now)).toBe("2 mo 5 d 4 h");
    expect(ago(new Date(now + 5000).toISOString(), now)).toBe("0 s");
  });
});
