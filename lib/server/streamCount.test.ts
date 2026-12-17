import { describe, expect, it } from "vitest";
import { SENT_DAYS, etDay, streamCounts, streamOpened, streamSent } from "./streamCount";

describe("streamCount", () => {
  it("counts open streams, and a close counts once however often it is called", () => {
    const before = streamCounts();
    const a = streamOpened();
    const b = streamOpened();
    expect(streamCounts()).toMatchObject({ open: before.open + 2, opened: before.opened + 2 });
    a(); a();
    expect(streamCounts()).toMatchObject({ open: before.open + 1, opened: before.opened + 2 });
    b();
    expect(streamCounts().open).toBe(before.open);
  });
  it("adds bytes up per Eastern day, keeping the last week", () => {
    // 03:30 UTC on 1 Jan 2030 is still 31 Dec in New York.
    expect(etDay(new Date("2030-01-01T03:30:00Z"))).toBe("2029-12-31");
    streamSent(100, new Date("2030-01-01T03:30:00Z"));
    streamSent(50, new Date("2030-01-01T04:30:00Z"));
    streamSent(7, new Date("2030-01-01T05:30:00Z"));
    const sent = streamCounts().sent;
    expect(sent.slice(-2)).toEqual([{ day: "2029-12-31", bytes: 150 }, { day: "2030-01-01", bytes: 7 }]);
    for (let d = 2; d <= 12; d++) streamSent(1, new Date(`2030-01-${String(d).padStart(2, "0")}T15:00:00Z`));
    expect(streamCounts().sent).toHaveLength(SENT_DAYS);
    expect(streamCounts().sent.at(-1)).toEqual({ day: "2030-01-12", bytes: 1 });
  });
});
