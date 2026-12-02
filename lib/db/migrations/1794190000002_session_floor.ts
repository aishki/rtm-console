import { type Kysely, sql } from "kysely";

// A floor per person: each signed-in browser keeps the floor it chose — an org ("commercial", "gbd",
// "specialty"), or an Admin's own "sim" or "demo" floor. NULL follows the person's default org, so the
// sessions already signed in carry on as before.
// Never edit this once it has run anywhere but a developer's PC: write a new migration.

/* eslint-disable @typescript-eslint/no-explicit-any -- a migration is frozen in time, so it does not use the app's table types */

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE app_session ADD COLUMN floor text`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE app_session DROP COLUMN floor`.execute(db);
}
