import { beforeEach, describe, expect, it, vi } from "vitest";
import { CSV_ONLY_TEXT, MAX_IMPORT_BYTES, TOO_LARGE_TEXT } from "@/lib/access/csvImport";
import { deny, signedIn } from "@/lib/server/guard";
import { importRequest, previewRequest } from "./access";
import { POST } from "@/app/api/access/import/route";
import { POST as PREVIEW } from "@/app/api/access/import/preview/route";

vi.mock("@/lib/server/guard", async real => ({ ...(await real<typeof import("@/lib/server/guard")>()), signedIn: vi.fn() }));
vi.mock("./access", async real => ({ ...(await real<typeof import("./access")>()), importRequest: vi.fn(), previewRequest: vi.fn() }));
vi.mock("./cgsone", async real => ({ ...(await real<typeof import("./cgsone")>()), cgsOne: () => null }));
vi.mock("./cgsauth", async real => ({ ...(await real<typeof import("./cgsauth")>()), cgsAuth: () => null }));

const send = (name: string, text: string, to = POST) => {
  const form = new FormData();
  form.set("file", new File([text], name));
  return to(new Request("http://x/api/access/import", { method: "POST", body: form }));
};

describe("POST /api/access/import", () => {
  beforeEach(() => {
    vi.mocked(signedIn).mockResolvedValue({ me: { domainId: "AG11111" } } as never);
    vi.mocked(importRequest).mockReset().mockResolvedValue({ status: 403, body: { error: "no" } });
  });

  it("passes the file's text on and answers with the decision", async () => {
    const res = await send("people.csv", "domain id,role\nAG22222,Agent");
    expect(res.status).toBe(403);
    expect(vi.mocked(importRequest).mock.calls[0].slice(0, 2)).toEqual([{ domainId: "AG11111" }, "domain id,role\nAG22222,Agent"]);
  });

  it("the preview route only previews", async () => {
    vi.mocked(previewRequest).mockResolvedValue({ status: 200, body: { rows: [] } });
    expect((await send("people.csv", "x", PREVIEW)).status).toBe(200);
    expect(vi.mocked(previewRequest).mock.calls[0][1]).toBe("x");
    expect((await send("people.xlsx", "x", PREVIEW)).status).toBe(400);
    expect(importRequest).not.toHaveBeenCalled();
  });

  it("refuses other file types and large files", async () => {
    const xlsx = await send("people.xlsx", "x");
    expect([xlsx.status, await xlsx.json()]).toEqual([400, { error: CSV_ONLY_TEXT }]);
    const big = await send("people.csv", "x".repeat(MAX_IMPORT_BYTES + 1));
    expect([big.status, await big.json()]).toEqual([413, { error: TOO_LARGE_TEXT }]);
    expect(importRequest).not.toHaveBeenCalled();
  });

  it("needs a signed-in person", async () => {
    vi.mocked(signedIn).mockResolvedValue(deny(401, "Not signed in."));
    expect((await send("people.csv", "")).status).toBe(401);
  });
});
