import { describe, expect, it, vi } from "vitest";
import type { OrgRole } from "@/lib/engine/identity";
import { chooseFloor, isFloorChoice, notifySessionFloor, onSessionFloorChange, resolveFloor } from "./floor";

const twoOrgs: OrgRole[] = [
  { org: "gbd", role: "tl", who: "u-tl" },
  { org: "specialty", role: "agent", who: "u-ag" },
];
const listed: OrgRole[] = [
  { org: "commercial", role: "admin", who: null },
  { org: "gbd", role: "admin", who: null },
  { org: "specialty", role: "admin", who: null },
];
const none = () => false;
const all = () => true;

describe("resolveFloor", () => {
  it("keeps a chosen org the person is on", () => {
    expect(resolveFloor("specialty", twoOrgs, false, none)).toEqual({ floor: "specialty", reset: false });
  });
  it("falls back to the default org for an org they are not on, and keeps the stored choice", () => {
    expect(resolveFloor("commercial", twoOrgs, false, none)).toEqual({ floor: "gbd", reset: false });
  });
  it("follows the default org when nothing is stored; listed people open on commercial", () => {
    expect(resolveFloor(null, twoOrgs, false, none)).toEqual({ floor: "gbd", reset: false });
    expect(resolveFloor(null, listed, false, none)).toEqual({ floor: "commercial", reset: false });
  });
  it("lets a listed person pick any org", () => {
    expect(resolveFloor("specialty", listed, false, none)).toEqual({ floor: "specialty", reset: false });
  });
  it("keeps sim or demo for a developer whose private floor runs, whatever their role", () => {
    expect(resolveFloor("sim", listed, true, all)).toEqual({ floor: "sim", reset: false });
    expect(resolveFloor("demo", listed, true, k => k === "demo")).toEqual({ floor: "demo", reset: false });
    expect(resolveFloor("demo", twoOrgs, true, all)).toEqual({ floor: "demo", reset: false });
  });
  it("resets sim or demo when the private floor is gone", () => {
    expect(resolveFloor("sim", listed, true, none)).toEqual({ floor: "commercial", reset: true });
    expect(resolveFloor("demo", listed, true, k => k === "sim")).toEqual({ floor: "commercial", reset: true });
  });
  it("never gives sim or demo to anyone but a developer, Admins included", () => {
    expect(resolveFloor("sim", listed, false, all)).toEqual({ floor: "commercial", reset: true });
    const seniors = listed.map(r => ({ ...r, role: "senior" as const }));
    expect(resolveFloor("sim", seniors, false, all)).toEqual({ floor: "commercial", reset: true });
    expect(resolveFloor("demo", twoOrgs, false, all)).toEqual({ floor: "gbd", reset: true });
  });
});

describe("isFloorChoice", () => {
  it("accepts an org, sim and demo only", () => {
    for (const x of ["commercial", "gbd", "specialty", "ingenio", "caremore", "sim", "demo"]) expect(isFloorChoice(x)).toBe(true);
    for (const x of [null, undefined, "", "gencloud", "Commercial", 3]) expect(isFloorChoice(x)).toBe(false);
  });
});

describe("onSessionFloorChange / notifySessionFloor", () => {
  it("tells only that session's watchers, until they unsubscribe", () => {
    const a = vi.fn(), b = vi.fn();
    const offA = onSessionFloorChange("sid-a", a);
    const offB = onSessionFloorChange("sid-b", b);
    notifySessionFloor("sid-a");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    offA();
    notifySessionFloor("sid-a");
    expect(a).toHaveBeenCalledTimes(1);
    offB();
    notifySessionFloor("sid-b");
    expect(b).not.toHaveBeenCalled();
    notifySessionFloor("sid-none");
  });
});

describe("chooseFloor", () => {
  const person = (orgs: OrgRole[]) => ({ orgs });
  const NOT_YOURS = { ok: false, status: 403, error: "Not one of your floors." };
  const NOT_ALLOWED = { ok: false, status: 403, error: "The simulation and demo floors are for developers." };

  it("allows an org the person is on, and refuses one they are not on", () => {
    expect(chooseFloor(person(twoOrgs), "specialty", false)).toEqual({ ok: true, floor: "specialty" });
    expect(chooseFloor(person(twoOrgs), "gbd", false)).toEqual({ ok: true, floor: "gbd" });
    expect(chooseFloor(person(twoOrgs), "commercial", false)).toEqual(NOT_YOURS);
  });

  it("allows Admins and Senior Leaders any org", () => {
    const seniors = listed.map(r => ({ ...r, role: "senior" as const }));
    for (const org of ["commercial", "gbd", "specialty"]) {
      expect(chooseFloor(person(listed), org, false)).toEqual({ ok: true, floor: org });
      expect(chooseFloor(person(seniors), org, false)).toEqual({ ok: true, floor: org });
    }
  });

  it("allows the simulator and the demo floor to developers only, whatever their role", () => {
    expect(chooseFloor(person(listed), "sim", true)).toEqual({ ok: true, floor: "sim" });
    expect(chooseFloor(person(twoOrgs), "demo", true)).toEqual({ ok: true, floor: "demo" });
    // Admins and Senior Leaders who are not developers see only the orgs.
    expect(chooseFloor(person(listed), "sim", false)).toEqual(NOT_ALLOWED);
    expect(chooseFloor(person(listed), "demo", false)).toEqual(NOT_ALLOWED);
    const seniors = listed.map(r => ({ ...r, role: "senior" as const }));
    expect(chooseFloor(person(seniors), "sim", false)).toEqual(NOT_ALLOWED);
    expect(chooseFloor(person(twoOrgs), "demo", false)).toEqual(NOT_ALLOWED);
  });

  it("refuses anything that is not a floor", () => {
    for (const x of [undefined, null, "", "gencloud", "Commercial", 3]) expect(chooseFloor(person(listed), x, false)).toEqual({ ok: false, status: 400, error: "Unknown floor." });
  });
});
