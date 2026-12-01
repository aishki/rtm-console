import { type Kysely, sql } from "kysely";

// The agent's desktop app acknowledges nudges through /api/desktop, so ack_via gains 'desktop'
// and reports can tell those apart from the console and desktop alerts. The check was created
// unnamed with the column, so it has PostgreSQL's default name.
// Never edit this once it has run anywhere but a developer's PC: write a new migration.

/* eslint-disable @typescript-eslint/no-explicit-any -- a migration is frozen in time, so it does not use the app's table types */

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE monitoring_instance DROP CONSTRAINT monitoring_instance_ack_via_check`.execute(db);
  await sql`ALTER TABLE monitoring_instance ADD CONSTRAINT monitoring_instance_ack_via_check CHECK (ack_via IN ('console', 'push', 'ack_all', 'desktop'))`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  // Desktop acknowledgements were made one at a time from the agent's own screen: closest is the console.
  await sql`UPDATE monitoring_instance SET ack_via = 'console' WHERE ack_via = 'desktop'`.execute(db);
  await sql`ALTER TABLE monitoring_instance DROP CONSTRAINT monitoring_instance_ack_via_check`.execute(db);
  await sql`ALTER TABLE monitoring_instance ADD CONSTRAINT monitoring_instance_ack_via_check CHECK (ack_via IN ('console', 'push', 'ack_all'))`.execute(db);
}
