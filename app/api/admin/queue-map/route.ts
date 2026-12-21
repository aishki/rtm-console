import { readSheets } from "@/lib/import/xlsx";
import { mergeQueueMap, parseQueueMap } from "@/lib/import/queueMap";
import { otherOrgQueues } from "@/lib/orgs";
import { queueKey } from "@/lib/queueStats";
import { actorOf, authorizeFor, deny } from "@/lib/server/guard";
import { loadQueueMap, saveQueueMap } from "@/lib/server/queueMapStore";
import { restartGencloud, runningOrgRuntimes } from "@/lib/server/runtime";
import type { QueueMapResult } from "@/lib/types";
import { importErrors, isWorkbook, uploadedFile } from "@/lib/server/upload";

/**
 * Replace the queue-to-LOB mapping for the towers in an uploaded WFM workbook. Admin only.
 * multipart/form-data: file (.xlsx). The live feed watches the mapped queues, so when the set of
 * queues changes it reconnects to watch the new set; the floor, ledger and strikes are kept.
 */
export async function POST(req: Request) {
  const ctx = await authorizeFor("mapping");
  if (ctx instanceof Response) return ctx;
  const up = await uploadedFile(req);
  if (up instanceof Response) return up;
  if (!(await isWorkbook(up.file))) return deny(400, "Upload the .xlsx file WFM sends.");

  let sheets;
  try { sheets = await readSheets(await up.file.arrayBuffer()); } catch {
    return importErrors(["The file could not be opened as an Excel workbook (.xlsx)."]);
  }
  const parsed = parseQueueMap(sheets);
  if (!parsed.ok) return importErrors(parsed.errors);

  const before = new Set(loadQueueMap().map(r => queueKey(r.queue)));
  const merged = mergeQueueMap(loadQueueMap(), parsed.rows);
  try { await saveQueueMap(merged, actorOf(ctx)); } catch (e) {
    console.error("Saving the queue map failed:", e instanceof Error ? e.message : e);
    return deny(503, "The mapping could not be saved. Nothing was changed; try again.");
  }

  const mapped = new Set(merged.map(r => queueKey(r.queue)));
  if (mapped.size !== before.size || [...mapped].some(q => !before.has(q))) restartGencloud();
  const unmappedWatched = [...new Set(runningOrgRuntimes().flatMap(rt => rt.engine.S.org.map(t => t.team)))].filter(team => !mapped.has(queueKey(team)));
  const result: QueueMapResult = {
    queues: merged.length,
    towers: [...new Set(parsed.rows.map(r => r.tower))],
    unmappedWatched,
    skipped: parsed.skipped,
    duplicates: parsed.duplicates,
    otherOrgs: otherOrgQueues(parsed.rows).map(g => ({ org: g.org, queues: g.queues.length })),
  };
  return Response.json(result);
}
