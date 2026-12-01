import { describe, expect, it } from "vitest";
import { actor } from "./floor";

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
