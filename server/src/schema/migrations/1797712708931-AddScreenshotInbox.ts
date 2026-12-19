import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "asset_job_status" ADD "screenshotAnalyzedAt" timestamp with time zone;`.execute(db);
  await sql`CREATE TABLE "screenshot_topic" (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "ownerId" uuid NOT NULL,
  "name" text NOT NULL,
  "icon" text,
  "source" text NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  "updateId" uuid NOT NULL DEFAULT immich_uuid_v7(),
  CONSTRAINT "screenshot_topic_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "screenshot_topic_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE UNIQUE INDEX "screenshot_topic_ownerId_name_idx" ON "screenshot_topic" ("ownerId", lower("name"));`.execute(db);
  await sql`CREATE INDEX "screenshot_topic_updateId_idx" ON "screenshot_topic" ("updateId");`.execute(db);
  await sql`CREATE OR REPLACE TRIGGER "screenshot_topic_updatedAt"
  BEFORE UPDATE ON "screenshot_topic"
  FOR EACH ROW
  EXECUTE FUNCTION updated_at();`.execute(db);
  await sql`CREATE TABLE "screenshot" (
  "assetId" uuid NOT NULL,
  "ownerId" uuid NOT NULL,
  "isScreenshot" boolean NOT NULL,
  "confidence" real NOT NULL,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "summary" text NOT NULL,
  "keyPoints" text[] NOT NULL,
  "tags" text[] NOT NULL,
  "links" text[] NOT NULL,
  "language" text,
  "model" text,
  "state" text NOT NULL DEFAULT 'inbox',
  "searchText" text NOT NULL,
  "analyzedAt" timestamp with time zone NOT NULL,
  "reviewedAt" timestamp with time zone,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  "updateId" uuid NOT NULL DEFAULT immich_uuid_v7(),
  CONSTRAINT "screenshot_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "asset" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "screenshot_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "screenshot_pkey" PRIMARY KEY ("assetId")
);`.execute(db);
  await sql`CREATE INDEX "screenshot_ownerId_state_idx" ON "screenshot" ("ownerId", "state");`.execute(db);
  await sql`CREATE INDEX "screenshot_updateId_idx" ON "screenshot" ("updateId");`.execute(db);
  await sql`CREATE OR REPLACE TRIGGER "screenshot_updatedAt"
  BEFORE UPDATE ON "screenshot"
  FOR EACH ROW
  EXECUTE FUNCTION updated_at();`.execute(db);
  await sql`CREATE TABLE "screenshot_topic_asset" (
  "topicId" uuid NOT NULL,
  "assetId" uuid NOT NULL,
  CONSTRAINT "screenshot_topic_asset_topicId_fkey" FOREIGN KEY ("topicId") REFERENCES "screenshot_topic" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "screenshot_topic_asset_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "screenshot" ("assetId") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "screenshot_topic_asset_pkey" PRIMARY KEY ("topicId", "assetId")
);`.execute(db);
  await sql`CREATE INDEX "screenshot_topic_asset_assetId_idx" ON "screenshot_topic_asset" ("assetId");`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('trigger_screenshot_topic_updatedAt', '{"type":"trigger","name":"screenshot_topic_updatedAt","sql":"CREATE OR REPLACE TRIGGER \\"screenshot_topic_updatedAt\\"\\n  BEFORE UPDATE ON \\"screenshot_topic\\"\\n  FOR EACH ROW\\n  EXECUTE FUNCTION updated_at();"}'::jsonb);`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('index_screenshot_topic_ownerId_name_idx', '{"type":"index","name":"screenshot_topic_ownerId_name_idx","sql":"CREATE UNIQUE INDEX \\"screenshot_topic_ownerId_name_idx\\" ON \\"screenshot_topic\\" (\\"ownerId\\", lower(\\"name\\"));"}'::jsonb);`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('trigger_screenshot_updatedAt', '{"type":"trigger","name":"screenshot_updatedAt","sql":"CREATE OR REPLACE TRIGGER \\"screenshot_updatedAt\\"\\n  BEFORE UPDATE ON \\"screenshot\\"\\n  FOR EACH ROW\\n  EXECUTE FUNCTION updated_at();"}'::jsonb);`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "screenshot_topic_asset";`.execute(db);
  await sql`DROP TABLE "screenshot";`.execute(db);
  await sql`DROP TABLE "screenshot_topic";`.execute(db);
  await sql`ALTER TABLE "asset_job_status" DROP COLUMN "screenshotAnalyzedAt";`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'trigger_screenshot_topic_updatedAt';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'index_screenshot_topic_ownerId_name_idx';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'trigger_screenshot_updatedAt';`.execute(db);
}
