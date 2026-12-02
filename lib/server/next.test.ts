import { describe, expect, it } from "vitest";
import { landingFor, safeNext } from "./next";

describe("safeNext", () => {
  it("only sends people on to a path on this site", () => {
    expect(safeNext("/ledger?x=1")).toBe("/ledger?x=1");
    expect(safeNext("https://evil.example")).toBe("/console");
    expect(safeNext("//evil.example")).toBe("/console");
    expect(safeNext("/\\evil.example")).toBe("/console");
    // Browsers drop tabs and newlines, which would turn these into "//evil.example".
    expect(safeNext("/\t/evil.example")).toBe("/console");
    expect(safeNext("/\n/evil.example")).toBe("/console");
    expect(safeNext(undefined)).toBe("/console");
  });
});

describe("landingFor", () => {
  it("goes to the page asked for, else the role's first tab", () => {
    expect(landingFor("/ledger", "agent")).toBe("/ledger");
    expect(landingFor("//evil.example", "tl")).toBe("/console");
    expect(landingFor(undefined, "agent")).toBe("/my-view");
    expect(landingFor(undefined, "senior")).toBe("/dashboards");
    expect(landingFor(undefined, "admin")).toBe("/console");
  });
});
