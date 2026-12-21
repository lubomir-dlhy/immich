import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "screenshot_topic" ADD "parentId" uuid;`.execute(db);
  await sql`ALTER TABLE "screenshot_topic" ADD CONSTRAINT "screenshot_topic_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "screenshot_topic" ("id") ON UPDATE CASCADE ON DELETE SET NULL;`.execute(db);
  await sql`CREATE INDEX "screenshot_topic_parentId_idx" ON "screenshot_topic" ("parentId");`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX "screenshot_topic_parentId_idx";`.execute(db);
  await sql`ALTER TABLE "screenshot_topic" DROP CONSTRAINT "screenshot_topic_parentId_fkey";`.execute(db);
  await sql`ALTER TABLE "screenshot_topic" DROP COLUMN "parentId";`.execute(db);
}
