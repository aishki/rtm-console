import { describe, expect, it } from "vitest";
import { NOT_CONNECTED_TEXT, NO_ACCESS_TEXT, STARTING_TEXT } from "@/lib/server/auth/sessions";
import { DOMAIN_ID_LENGTH, deniedOf, domainIdChars, looksLikeDomainId } from "./signIn";

describe("domainIdChars", () => {
  it("upper-cases and keeps letters and digits only, up to seven", () => {
    expect(domainIdChars("ag12345")).toBe("AG12345");
    expect(domainIdChars(" ag12345 \n")).toBe("AG12345");
    expect(domainIdChars("ag 123-45")).toBe("AG12345");
    expect(domainIdChars("AG123456789")).toBe("AG12345");
    expect(domainIdChars("")).toBe("");
    expect(DOMAIN_ID_LENGTH).toBe(7);
  });
});

describe("looksLikeDomainId", () => {
  it("is two letters then five digits", () => {
    expect(looksLikeDomainId("AG12345")).toBe(true);
    expect(looksLikeDomainId("1234567")).toBe(false);
    expect(looksLikeDomainId("AG1234")).toBe(false);
  });
});

describe("deniedOf", () => {
  it("knows the server's two floor refusals and nothing else", () => {
    expect(deniedOf(403, NO_ACCESS_TEXT)).toBe("no-access");
    expect(deniedOf(503, STARTING_TEXT)).toBe("starting");
    expect(deniedOf(503, NOT_CONNECTED_TEXT)).toBe("not-connected");
    expect(deniedOf(403, "Your role does not allow this action.")).toBeNull();
    expect(deniedOf(503, "Sign-in is unavailable right now. Try again shortly.")).toBeNull();
    expect(deniedOf(200, NO_ACCESS_TEXT)).toBeNull();
  });
});
