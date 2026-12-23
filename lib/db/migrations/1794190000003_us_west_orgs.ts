import { type Kysely, sql } from "kysely";

// Two more Genesys US West orgs: Anthem Ingenio and Caremore. Their rosters, call-outs and queue map rows
// point at genesys_org, so run this before starting a build that watches them.
// Queue map rows already saved with one of these names in the Org column are linked to it, matched as
// lib/orgs.ts does: ignoring case and punctuation.
// Never edit this once it has run anywhere but a developer's PC: write a new migration.

/* eslint-disable @typescript-eslint/no-explicit-any -- a migration is frozen in time, so it does not use the app's table types */

const ORGS = [
  { org_id: "ingenio", region_id: "us-west-2", name: "Anthem Ingenio" },
  { org_id: "caremore", region_id: "us-west-2", name: "Caremore" },
];

export async function up(db: Kysely<any>): Promise<void> {
  await db.insertInto("genesys_org").values(ORGS).execute();
  await sql`UPDATE queue_lob_map SET org_id = 'ingenio' WHERE regexp_replace(lower(org_name), '[^a-z0-9]', '', 'g') = 'anthemingenio'`.execute(db);
  await sql`UPDATE queue_lob_map SET org_id = 'caremore' WHERE regexp_replace(lower(org_name), '[^a-z0-9]', '', 'g') = 'caremore'`.execute(db);
}

/** Fails, changing nothing, once either org has a roster or call-outs: those rows point at it. */
export async function down(db: Kysely<any>): Promise<void> {
  const ids = ORGS.map(o => o.org_id);
  await db.updateTable("queue_lob_map").set({ org_id: null }).where("org_id", "in", ids).execute();
  await db.deleteFrom("genesys_org").where("org_id", "in", ids).execute();
}
