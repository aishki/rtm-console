import { type Kysely, sql } from "kysely";

// Desktop alerts follow the signed-in person: a subscription now names the Domain ID it belongs to and
// the session (its hash) that registered it, so signing out or an ended session takes the browser's
// alerts with it. The old columns held the "View as" person. Every saved subscription is dropped: none of
// them says who is behind it, so each browser registers again after signing in.
// Never edit this once it has run anywhere but a developer's PC: write a new migration.

/* eslint-disable @typescript-eslint/no-explicit-any -- a migration is frozen in time, so it does not use the app's table types */

export async function up(db: Kysely<any>): Promise<void> {
  await sql`DELETE FROM push_subscription`.execute(db);
  await sql`ALTER TABLE push_subscription DROP COLUMN person_id, DROP COLUMN role`.execute(db);
  await sql`ALTER TABLE push_subscription ADD COLUMN domain_id text NOT NULL, ADD COLUMN session_hash text`.execute(db);
  await db.schema.createIndex("push_subscription_session").on("push_subscription").column("session_hash").execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  // The rows are gone either way: they cannot be given a view they never had.
  await sql`DELETE FROM push_subscription`.execute(db);
  await db.schema.dropIndex("push_subscription_session").execute();
  await sql`ALTER TABLE push_subscription DROP COLUMN domain_id, DROP COLUMN session_hash`.execute(db);
  await sql`ALTER TABLE push_subscription ADD COLUMN person_id text, ADD COLUMN role text NOT NULL`.execute(db);
}
