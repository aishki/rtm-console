import { type Kysely, sql } from "kysely";

// Sign-in with CGSAuth: a signed-in browser is a row in app_session, found by the SHA-256 of its
// cookie (the cookie itself is never stored). pwd_changed_at is the CGSAuth password stamp seen at
// sign-in: the session ends when it changes. audit_event.actor_domain_id keeps the signed-in
// person's Domain ID beside the uid that actor_id holds.
// Never edit this once it has run anywhere but a developer's PC: write a new migration.

/* eslint-disable @typescript-eslint/no-explicit-any -- a migration is frozen in time, so it does not use the app's table types */

export async function up(db: Kysely<any>): Promise<void> {
  await db.schema.createTable("app_session")
    .addColumn("session_hash", "text", c => c.primaryKey())
    .addColumn("domain_id", "text", c => c.notNull())
    .addColumn("name", "text", c => c.notNull())
    .addColumn("created_at", "timestamptz", c => c.notNull())
    .addColumn("expires_at", "timestamptz", c => c.notNull())
    .addColumn("checked_at", "timestamptz", c => c.notNull())
    .addColumn("pwd_changed_at", "timestamptz")
    .addColumn("ip", "text", c => c.notNull().defaultTo(""))
    .addColumn("user_agent", "text", c => c.notNull().defaultTo(""))
    .execute();
  await db.schema.createIndex("app_session_expires").on("app_session").column("expires_at").execute();
  await sql`ALTER TABLE audit_event ADD COLUMN actor_domain_id text`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE audit_event DROP COLUMN actor_domain_id`.execute(db);
  await db.schema.dropTable("app_session").execute();
}
