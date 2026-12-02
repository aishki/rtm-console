import { beforeEach, describe, expect, it, vi } from "vitest";

// The token route with Genesys and the runtime faked: what matters is which org gets saved and started.
const m = vi.hoisted(() => ({
  startOrg: vi.fn(), restartGencloud: vi.fn(), orgRuntime: vi.fn(), saveGenesysToken: vi.fn(),
  me: { org: "gbd" as string | null },
  denied: null as null | "starting" | "no-access",
}));
vi.mock("@/lib/server/runtime", () => ({
  startOrg: m.startOrg, restartGencloud: m.restartGencloud, orgRuntime: m.orgRuntime,
  orgApiBase: () => "https://api.example.invalid", gencloudConfig: () => ({ getQueueNames: () => ["Q"] }),
}));
vi.mock("@/lib/server/tokenStore", () => ({ saveGenesysToken: m.saveGenesysToken, validAdminSecret: (s: string) => s === "secret" }));
vi.mock("@/lib/server/session", () => ({
  readSession: async () => (m.denied ? { denied: m.denied } : { sid: "s1", me: m.me, floor: "gbd" }),
}));
vi.mock("@/lib/feed/GencloudFeed", () => ({
  gencloudClient: () => ({ getWatchedQueues: async () => [{ id: "q" }], readableQueues: async (q: unknown[]) => ({ readable: q, forbidden: [] }) }),
}));

import { POST } from "@/app/api/admin/token/route";

const post = (body: object) => POST(new Request("http://x/api/admin/token", { method: "POST", body: JSON.stringify({ secret: "secret", token: "tok", ...body }) }));

beforeEach(() => {
  vi.clearAllMocks();
  m.me.org = "gbd";
  m.denied = null;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ name: "Someone" })));
});

describe("saving a token", () => {
  it("starts an org that is not running, so its people get in without a restart", async () => {
    m.orgRuntime.mockReturnValue(undefined);
    const res = await post({ org: "specialty" });
    expect(res.status).toBe(200);
    expect(m.saveGenesysToken).toHaveBeenCalledWith("specialty", "tok");
    expect(m.startOrg).toHaveBeenCalledWith("specialty");
    expect(m.restartGencloud).not.toHaveBeenCalled();
  });

  it("reconnects an org that is already running", async () => {
    m.orgRuntime.mockReturnValue({});
    await post({ org: "gbd" });
    expect(m.restartGencloud).toHaveBeenCalledWith("gbd");
    expect(m.startOrg).not.toHaveBeenCalled();
  });

  it("defaults to the org the caller is viewing, else commercial", async () => {
    m.orgRuntime.mockReturnValue(undefined);
    await post({});
    expect(m.saveGenesysToken).toHaveBeenLastCalledWith("gbd", "tok");
    m.me.org = null;
    await post({});
    expect(m.saveGenesysToken).toHaveBeenLastCalledWith("commercial", "tok");
  });

  it("is open to a session not let in yet (no org has a token): the admin secret alone decides", async () => {
    m.orgRuntime.mockReturnValue(undefined);
    m.denied = "starting";
    const res = await post({});
    expect(res.status).toBe(200);
    expect(m.saveGenesysToken).toHaveBeenLastCalledWith("commercial", "tok");
    expect((await post({ secret: "wrong" })).status).toBe(401);
  });
});
