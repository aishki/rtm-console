import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QueueMapRow } from "@/lib/import/queueMap";

const m = vi.hoisted(() => ({ map: [] as unknown[], sheet: [] as string[][], restart: vi.fn() }));
vi.mock("@/lib/server/guard", () => ({ authorizeFor: async () => ({}), actorOf: () => null, deny: (status: number, error: string) => Response.json({ error }, { status }) }));
vi.mock("@/lib/server/upload", () => ({ uploadedFile: async () => ({ file: new Blob() }), isWorkbook: async () => true, importErrors: (e: string[]) => Response.json(e, { status: 422 }) }));
vi.mock("@/lib/import/xlsx", () => ({ readSheets: async () => ({ "Queue-to-LOB mapping": m.sheet }) }));
vi.mock("@/lib/server/queueMapStore", () => ({ loadQueueMap: () => m.map, saveQueueMap: async (rows: unknown[]) => { m.map = rows; } }));
vi.mock("@/lib/server/runtime", () => ({ restartGencloud: m.restart, runningOrgRuntimes: () => [] }));

import { POST } from "@/app/api/admin/queue-map/route";

const saved = (queue: string, org?: string): QueueMapRow => ({ tower: "T", subTower: "S", lob: "L", queue, ...(org && { org }) });
const upload = async (...rows: [string, string][]) => {
  m.sheet = [["Tower", "Sub Tower", "LOB", "Queues", "Org"], ...rows.map(([q, org]) => ["T", "S", "L", q, org])];
  return (await POST(new Request("http://rtm.test/api/admin/queue-map", { method: "POST" }))).json();
};

describe("POST /api/admin/queue-map", () => {
  beforeEach(() => { m.restart.mockClear(); });

  it("reconnects the orgs a queue leaves when only its Org is corrected", async () => {
    m.map = [saved("Q1")];
    const r = await upload(["Q1", "Anthem Commercial"]);
    expect(m.restart.mock.calls).toEqual([["gbd"], ["specialty"], ["ingenio"], ["caremore"]]);
    expect(r.noOrg).toEqual([]);
  });
  it("leaves every feed alone when no org's queues change", async () => {
    m.map = [saved("Q1", "Anthem Commercial")];
    await upload(["Q1", "Anthem-Commercial"]);
    expect(m.restart).not.toHaveBeenCalled();
  });
  it("names the upload's queues with a blank Org", async () => {
    m.map = [];
    const r = await upload(["Q2", ""], ["Q1", ""], ["Q3", "Anthem GBD"]);
    expect(r.noOrg).toEqual(["Q1", "Q2"]);
  });
});
