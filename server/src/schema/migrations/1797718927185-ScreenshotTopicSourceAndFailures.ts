import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "asset_job_status" ADD "screenshotAnalysisFailures" integer NOT NULL DEFAULT 0;`.execute(db);
  await sql`ALTER TABLE "screenshot" ADD "topicsEditedAt" timestamp with time zone;`.execute(db);
  await sql`ALTER TABLE "screenshot_topic_asset" ADD "source" text NOT NULL DEFAULT 'ai';`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "asset_job_status" DROP COLUMN "screenshotAnalysisFailures";`.execute(db);
  await sql`ALTER TABLE "screenshot" DROP COLUMN "topicsEditedAt";`.execute(db);
  await sql`ALTER TABLE "screenshot_topic_asset" DROP COLUMN "source";`.execute(db);
}
