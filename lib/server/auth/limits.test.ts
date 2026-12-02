import { describe, expect, it } from "vitest";
import { clientIp, limiter } from "./limits";

const MIN = 60_000;

describe("limiter", () => {
  it("lets a key through max times in a window, then makes it wait for the rest of the window", () => {
    const l = limiter(3, 100, MIN);
    const now = 1_000_000;
    for (let i = 0; i < 3; i++) {
      expect(l.wait("a", now)).toBe(0);
      l.hit("a", now);
    }
    expect(l.wait("a", now)).toBe(60);
    expect(l.wait("a", now + 30_000)).toBe(30);
    expect(l.wait("b", now)).toBe(0);
  });

  it("starts afresh once the window has passed", () => {
    const l = limiter(2, 100, MIN);
    const now = 1_000_000;
    l.hit("a", now);
    l.hit("a", now);
    expect(l.wait("a", now + MIN)).toBe(0);
    l.hit("a", now + MIN);
    expect(l.wait("a", now + MIN)).toBe(0);
  });

  it("holds every key once the global count is reached, however the keys are named", () => {
    const l = limiter(10, 5, MIN);
    const now = 1_000_000;
    for (let i = 0; i < 5; i++) l.hit(`spoofed-${i}`, now);
    expect(l.wait("someone-new", now)).toBe(60);
    expect(l.wait("someone-new", now + MIN)).toBe(0);
  });

  it("forgets one key on clear, leaving the global count", () => {
    const l = limiter(1, 2, MIN);
    const now = 1_000_000;
    l.hit("a", now);
    expect(l.wait("a", now)).toBe(60);
    l.clear("a");
    expect(l.wait("a", now)).toBe(0);
    l.hit("b", now);
    expect(l.wait("c", now)).toBe(60);
  });
});

describe("clientIp", () => {
  const req = (xff?: string) => new Request("http://local.test/", { headers: xff ? { "x-forwarded-for": xff } : {} });
  it("takes the right-most X-Forwarded-For entry", () => {
    expect(clientIp(req("1.1.1.1, 10.0.0.9"))).toBe("10.0.0.9");
    expect(clientIp(req("10.0.0.9"))).toBe("10.0.0.9");
  });
  it("is local without the header", () => {
    expect(clientIp(req())).toBe("local");
    expect(clientIp(req(" , "))).toBe("local");
  });
});
