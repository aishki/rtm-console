import { describe, expect, it } from "vitest";
import { normalizeDomainId } from "./domainId";

describe("normalizeDomainId", () => {
  it("trims and upper-cases", () => expect(normalizeDomainId(" ag12345\n")).toBe("AG12345"));
  it.each(["AG1234", "A112345", "AG123456", "", 123, null, undefined])("rejects %j", v => expect(normalizeDomainId(v)).toBeNull());
});
