import { describe, expect, it } from "vitest";
import { safeNext } from "./next";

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
