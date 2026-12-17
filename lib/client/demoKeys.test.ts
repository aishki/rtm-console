import { describe, expect, it } from "vitest";
import { demoControls, keyAction } from "./demoKeys";

describe("the presenter's controls", () => {
  it("key 1 is the sample pop-up for developers, else the next strike on the demo floor", () => {
    expect(keyAction("1", { dev: true, cue: true })).toBe("sample");
    expect(keyAction("1", { dev: true, cue: false })).toBe("sample");
    expect(keyAction("1", { dev: false, cue: true })).toBe("next");
    expect(keyAction("1", { dev: false, cue: false })).toBeNull();
  });

  it("2 and 3 are the next strike and 0 a fresh cue agent, on the demo floor only", () => {
    for (const dev of [true, false]) {
      expect([keyAction("2", { dev, cue: true }), keyAction("3", { dev, cue: true }), keyAction("0", { dev, cue: true })]).toEqual(["next", "next", "reset"]);
      expect([keyAction("2", { dev, cue: false }), keyAction("0", { dev, cue: false })]).toEqual([null, null]);
    }
    expect(keyAction("4", { dev: true, cue: true })).toBeNull();
  });

  it("the buttons match the keys: on the demo floor, every action anyone there can take by key", () => {
    expect(demoControls({ dev: true, cue: true }).map(c => [c.action, c.keys])).toEqual([["sample", "1"], ["next", "2 or 3"], ["reset", "0"]]);
    expect(demoControls({ dev: false, cue: true }).map(c => [c.action, c.keys])).toEqual([["next", "1, 2 or 3"], ["reset", "0"]]);
    expect(demoControls({ dev: true, cue: false })).toEqual([]);
    expect(demoControls({ dev: false, cue: false })).toEqual([]);
  });
});
