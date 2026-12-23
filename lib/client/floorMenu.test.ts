import { describe, expect, it } from "vitest";
import { chosenMessage, floorEntries, floorLabel, loadingText } from "./floorMenu";

const all = (role: "admin" | "senior") => (["commercial", "gbd", "specialty", "ingenio", "caremore"] as const).map(org => ({ org, role, connected: org !== "specialty" }));

describe("floorEntries", () => {
  it("lists a person's orgs by name and region with their role on each", () => {
    expect(floorEntries([{ org: "gbd", role: "tl", connected: true }, { org: "specialty", role: "agent", connected: true }], false)).toEqual([
      { id: "gbd", label: "Anthem GBD · US West", role: "Team Lead / AM", notConnected: false },
      { id: "specialty", label: "Anthem Specialty · US West", role: "Agent", notConnected: false },
    ]);
  });

  it("marks an org without a token Not connected, and gives developers the simulator and demo floor", () => {
    const admin = floorEntries(all("admin"), true);
    expect(admin.map(e => e.label)).toEqual(["Anthem Commercial · US East", "Anthem GBD · US West", "Anthem Specialty · US West", "Anthem Ingenio · US West", "Caremore · US West", "Simulator", "Demo floor"]);
    expect(admin.find(e => e.id === "specialty")).toMatchObject({ notConnected: true });
    expect(admin.find(e => e.id === "sim")).toMatchObject({ role: null, notConnected: false });
  });

  it("gives a Senior Leader every org but no private floors", () => {
    expect(floorEntries(all("senior"), false).map(e => e.id)).toEqual(["commercial", "gbd", "specialty", "ingenio", "caremore"]);
  });

  it("keeps ORGS order whatever order the orgs arrive in", () => {
    expect(floorEntries([{ org: "specialty", role: "tl", connected: true }, { org: "commercial", role: "agent", connected: true }], false).map(e => e.id))
      .toEqual(["commercial", "specialty"]);
  });

  it("is a single entry for a person on one org, so the switcher hides", () => {
    expect(floorEntries([{ org: "gbd", role: "mgr", connected: true }], false)).toHaveLength(1);
  });
});

describe("floorLabel", () => {
  it("names the floor being viewed", () => {
    expect(floorLabel("gbd")).toBe("Anthem GBD · US West");
    expect(floorLabel("sim")).toBe("Simulator");
    expect(floorLabel("demo")).toBe("Demo floor");
  });
});

describe("chosenMessage", () => {
  const base = { feed: null, genesysOrg: null, realNames: false, notice: null } as const;
  it("says what is now on screen, or why an org shows nothing yet", () => {
    expect(chosenMessage({ ...base, feed: "gencloud", genesysOrg: "gbd" })).toEqual(["Live feed: Anthem GBD", "Genesys US West. The first time, agent states take a few minutes to load."]);
    expect(chosenMessage({ ...base, genesysOrg: "gbd", notice: "This org is not connected yet." })).toEqual(["Live feed: Anthem GBD", "This org is not connected yet."]);
    expect(chosenMessage({ ...base, feed: "demo" })[0]).toBe("Demo floor is on");
    expect(chosenMessage({ ...base, feed: "sim", realNames: true })[1]).toBe("Team and agent names are real. Every state change, call-out and incident is invented.");
    expect(chosenMessage({ ...base, feed: "sim" })[1]).toBe("No Genesys roster was available, so the sample teams and names are in use.");
  });
});

describe("loadingText", () => {
  it("names the floor being loaded, or the floor in general at sign-in", () => {
    expect(loadingText("gbd")).toBe("Loading Anthem GBD · US West…");
    expect(loadingText("sim")).toBe("Loading Simulator…");
    expect(loadingText(null)).toBe("Loading the floor…");
  });
});
