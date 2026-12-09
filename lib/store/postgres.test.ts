import { describe, expect, it } from "vitest";
import { cannotSucceed } from "./postgres";

const pgError = (code: string) => Object.assign(new Error("x"), { code });

describe("cannotSucceed", () => {
  it("gives up on bad data, broken constraints, bad statements, limits and a malformed message", () => {
    for (const code of ["22P02", "23514", "23505", "42P01", "54000", "08P01"]) expect(cannotSucceed(pgError(code))).toBe(true);
  });

  it("keeps waiting out a lost connection, a full disk, a database starting up, or a deadlock", () => {
    for (const code of ["08006", "08001", "53100", "57P03", "40P01", "40001"]) expect(cannotSucceed(pgError(code))).toBe(false);
  });

  it("keeps waiting on an error with no database code", () => {
    expect(cannotSucceed(new Error("Connection terminated unexpectedly"))).toBe(false);
    expect(cannotSucceed(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe(false);
    expect(cannotSucceed("x")).toBe(false);
    expect(cannotSucceed(null)).toBe(false);
  });
});
