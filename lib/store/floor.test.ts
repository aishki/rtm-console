import { describe, expect, it } from "vitest";
import { IN_CHUNK, actor, batches } from "./floor";

describe("batches", () => {
  it("splits a list into batches no bigger than one statement should take, keeping every item in order", () => {
    const xs = Array.from({ length: IN_CHUNK * 2 + 1 }, (_, i) => i);
    const out = batches(xs);
    expect(out.map(b => b.length)).toEqual([IN_CHUNK, IN_CHUNK, 1]);
    expect(out.flat()).toEqual(xs);
  });

  it("makes no batch from an empty list", () => {
    expect(batches([])).toEqual([]);
  });
});

describe("actor", () => {
  it("names the person and role acted as, and the signed-in Domain ID", () => {
    expect(actor({ role: "tl", who: "tl1", domainId: "AG12345" })).toEqual({ actor_id: "tl1", actor_role: "tl", actor_domain_id: "AG12345" });
  });

  it("leaves the Domain ID null for a plain view or a null domainId", () => {
    expect(actor({ role: "admin", who: null })).toEqual({ actor_id: null, actor_role: "admin", actor_domain_id: null });
    expect(actor({ role: "mgr", who: "m1", domainId: null }).actor_domain_id).toBeNull();
  });

  it("is all null with no actor", () => {
    const none = { actor_id: null, actor_role: null, actor_domain_id: null };
    expect(actor(null)).toEqual(none);
    expect(actor(undefined)).toEqual(none);
  });
});
