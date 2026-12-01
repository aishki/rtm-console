import { describe, expect, it } from "vitest";
import { sessionCookieOptions } from "./cookie";

const req = (url: string, proto?: string) => new Request(url, { headers: proto ? { "x-forwarded-proto": proto } : {} });

describe("sessionCookieOptions", () => {
  it("is always Secure outside development and test", () => {
    for (const env of ["staging", "production"]) {
      expect(sessionCookieOptions(env, req("http://rtm.example/")).secure).toBe(true);
    }
  });
  it("is Secure in development and test only over HTTPS", () => {
    expect(sessionCookieOptions("development", req("http://localhost:3004/")).secure).toBe(false);
    expect(sessionCookieOptions("test", req("https://localhost/")).secure).toBe(true);
    expect(sessionCookieOptions("development", req("http://localhost/", "https")).secure).toBe(true);
  });
  it("is HttpOnly, SameSite=Lax, for the whole site", () => {
    expect(sessionCookieOptions("production", req("http://rtm.example/"))).toEqual({ path: "/", httpOnly: true, sameSite: "lax", secure: true });
  });
});
