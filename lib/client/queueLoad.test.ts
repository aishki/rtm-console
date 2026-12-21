import { describe, expect, it } from "vitest";
import type { QueueLoad } from "@/lib/feed/FeedSource";
import { notPulled, notPulledText, queueLoadText, queuesByRegion, queuesShort } from "./queueLoad";

const at = "2026-12-18T12:00:00.000Z";
const none = { notInOrg: [], noPermission: [], noMembers: [] };
const full: QueueLoad = { mapped: 40, found: 40, watched: 40, forbidden: 0, withMembers: 40, at, missing: none };
const short: QueueLoad = {
  mapped: 320, found: 314, watched: 312, forbidden: 2, withMembers: null, at,
  missing: { notInOrg: ["Q_ALPHA", "Q_BRAVO", "Q_CHARLIE", "Q_DELTA", "Q_ECHO", "Q_FOXTROT"], noPermission: ["Q_GOLF", "Q_HOTEL"], noMembers: null },
};

describe("queues loaded", () => {
  it("says what loaded and what did not", () => {
    expect(queueLoadText(null)).toBe("not loaded since start-up");
    expect(queueLoadText(full)).toBe("40 of 40 mapped · members 40");
    expect(queueLoadText(short)).toBe("312 of 320 mapped · 6 not in this org · 2 no permission · members loading");
    expect(queueLoadText({ mapped: null, found: 12, watched: 12, forbidden: 0, withMembers: 11, at, missing: none })).toBe("12 from the saved view · members 11");
    expect(queuesShort(full)).toBe(false);
    expect(queuesShort(short)).toBe(true);
    expect(queuesShort({ ...full, withMembers: 39 })).toBe(true);
  });

  it("names the queues not pulled, by reason, leaving out reasons with none", () => {
    expect(notPulled(null)).toEqual([]);
    expect(notPulled(full)).toEqual([]);
    expect(notPulled(short).map(g => [g.why, g.names.length])).toEqual([["Not in this org", 6], ["No permission", 2]]);
    expect(notPulled({ ...full, withMembers: 39, missing: { ...none, noMembers: ["Q_INDIA"] } })).toEqual([{ why: "Members not loaded", names: ["Q_INDIA"] }]);
  });

  it("copies the names one a line under each reason", () => {
    expect(notPulledText("Org A", [{ why: "Not in this org", names: ["Q_ALPHA", "Q_BRAVO"] }, { why: "No permission", names: ["Q_GOLF"] }])).toBe(
      "Org A: queues not pulled\n\nNot in this org (2)\nQ_ALPHA\nQ_BRAVO\n\nNo permission (1)\nQ_GOLF",
    );
  });

  it("adds orgs up per region", () => {
    expect(queuesByRegion([{ region: "US East", queues: full }, { region: "US West", queues: short }, { region: "US West", queues: null }])).toEqual([
      { region: "US East", orgs: 1, reported: 1, mapped: 40, watched: 40, notInOrg: 0, forbidden: 0, withMembers: 40 },
      { region: "US West", orgs: 2, reported: 1, mapped: 320, watched: 312, notInOrg: 6, forbidden: 2, withMembers: 0 },
    ]);
  });
});
