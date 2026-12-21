import { Injectable } from '@nestjs/common';
import { Kysely, sql, type Insertable, type Updateable } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { InjectKysely } from 'nestjs-kysely';
import { SCREENSHOT_ANALYSIS_MAX_FAILURES } from 'src/constants.js';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import {
  AssetFileType,
  AssetType,
  AssetVisibility,
  DatabaseLock,
  ScreenshotState,
  ScreenshotTopicSource,
} from 'src/enum.js';
import { DB } from 'src/schema/index.js';
import { ScreenshotTopicTable } from 'src/schema/tables/screenshot-topic.table.js';
import { ScreenshotTable } from 'src/schema/tables/screenshot.table.js';
import { withFilePath } from 'src/utils/database.js';

export type ScreenshotAnalysisValues = Omit<
  Insertable<ScreenshotTable>,
  'state' | 'reviewedAt' | 'topicsEditedAt' | 'removedAt' | 'searchText' | 'createdAt' | 'updatedAt' | 'updateId'
>;

export type ScreenshotTopicInput = { name: string; parent: string | null; icon: string | null };

type TopicValues = { name: string; icon: string | null; parentId: string | null };

export type ScreenshotSearchOptions = {
  states: ScreenshotState[];
  topicId?: string;
  query?: string;
  page: number;
  size: number;
};

export const VISIBLE_ASSET_STATES = [AssetVisibility.Timeline, AssetVisibility.Archive];

const escapeLike = (value: string) => value.replaceAll(/[\\%_]/g, (match) => `\\${match}`);

type Executor = Kysely<DB>;

@Injectable()
export class ScreenshotRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  @GenerateSql({ params: [DummyValue.UUID] })
  getAssetForAnalysis(id: string) {
    return this.db
      .selectFrom('asset')
      .leftJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .leftJoin('asset_job_status', 'asset_job_status.assetId', 'asset.id')
      .leftJoin('screenshot', 'screenshot.assetId', 'asset.id')
      .select((eb) => [
        'asset.id',
        'asset.ownerId',
        'asset.type',
        'asset.visibility',
        'asset.deletedAt',
        'asset.originalFileName',
        'asset_exif.make',
        'asset_exif.model',
        'asset_exif.description',
        'asset_job_status.screenshotAnalyzedAt',
        'asset_job_status.screenshotAnalysisFailures',
        'screenshot.removedAt as screenshotRemovedAt',
        withFilePath(eb, AssetFileType.Preview).as('previewFile'),
      ])
      .where('asset.id', '=', id)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.BOOLEAN], stream: true })
  streamAssetsForAnalysis(force?: boolean) {
    return this.db
      .selectFrom('asset')
      .select(['asset.id'])
      .$if(!force, (qb) =>
        qb
          .leftJoin('asset_job_status', 'asset_job_status.assetId', 'asset.id')
          .where('asset_job_status.screenshotAnalyzedAt', 'is', null)
          .where((eb) =>
            eb.or([
              eb('asset_job_status.screenshotAnalysisFailures', 'is', null),
              eb('asset_job_status.screenshotAnalysisFailures', '<', SCREENSHOT_ANALYSIS_MAX_FAILURES),
            ]),
          ),
      )
      .where('asset.type', '=', AssetType.Image)
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', 'in', VISIBLE_ASSET_STATES)
      .stream();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async markAnalyzed(assetId: string) {
    await this.db
      .insertInto('asset_job_status')
      .values({ assetId, screenshotAnalyzedAt: new Date(), screenshotAnalysisFailures: 0 })
      .onConflict((oc) =>
        oc.column('assetId').doUpdateSet({ screenshotAnalyzedAt: new Date(), screenshotAnalysisFailures: 0 }),
      )
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async recordFailure(assetId: string) {
    await this.db
      .insertInto('asset_job_status')
      .values({ assetId, screenshotAnalysisFailures: 1 })
      .onConflict((oc) =>
        oc.column('assetId').doUpdateSet({
          screenshotAnalysisFailures: sql`"asset_job_status"."screenshotAnalysisFailures" + 1`,
        }),
      )
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.NUMBER] })
  async getTopicPaths(ownerId: string, limit: number) {
    const rows = await this.db
      .selectFrom('screenshot_topic')
      .leftJoin('screenshot_topic as parent', 'parent.id', 'screenshot_topic.parentId')
      .leftJoin('screenshot_topic_asset', 'screenshot_topic_asset.topicId', 'screenshot_topic.id')
      .select(['screenshot_topic.name', 'parent.name as parentName'])
      .where('screenshot_topic.ownerId', '=', ownerId)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('screenshot_topic as child')
              .select('child.id')
              .whereRef('child.parentId', '=', 'screenshot_topic.id'),
          ),
        ),
      )
      .groupBy(['screenshot_topic.id', 'parent.name'])
      .orderBy(sql`count("screenshot_topic_asset"."assetId")`, 'desc')
      .orderBy('parent.name')
      .orderBy('screenshot_topic.name')
      .limit(limit)
      .execute();
    return rows.map(({ name, parentName }) => (parentName ? `${parentName} > ${name}` : name));
  }

  saveAnalysis(values: ScreenshotAnalysisValues, topics: ScreenshotTopicInput[]) {
    return this.db.transaction().execute(async (trx) => {
      await this.lockOwner(trx, values.ownerId);
      const { topicsEditedAt } = await trx
        .insertInto('screenshot')
        .values({ ...values, searchText: '', removedAt: null })
        .onConflict((oc) =>
          oc.column('assetId').doUpdateSet((eb) => ({
            isScreenshot: eb.ref('excluded.isScreenshot'),
            confidence: eb.ref('excluded.confidence'),
            kind: eb.ref('excluded.kind'),
            title: eb.ref('excluded.title'),
            summary: eb.ref('excluded.summary'),
            keyPoints: eb.ref('excluded.keyPoints'),
            tags: eb.ref('excluded.tags'),
            links: eb.ref('excluded.links'),
            language: eb.ref('excluded.language'),
            model: eb.ref('excluded.model'),
            analyzedAt: eb.ref('excluded.analyzedAt'),
            removedAt: null,
          })),
        )
        .returning('screenshot.topicsEditedAt')
        .executeTakeFirstOrThrow();

      if (!topicsEditedAt) {
        await trx
          .deleteFrom('screenshot_topic_asset')
          .where('screenshot_topic_asset.assetId', '=', values.assetId)
          .where('screenshot_topic_asset.source', '=', ScreenshotTopicSource.Ai)
          .execute();

        if (topics.length > 0) {
          const topicIds = await this.ensureAiTopics(trx, values.ownerId, topics);
          await this.linkTopics(
            trx,
            topicIds.map((topicId) => ({ topicId, assetId: values.assetId })),
            ScreenshotTopicSource.Ai,
          );
        }

        await this.deleteEmptyAiTopics(trx, values.ownerId);
      }

      await this.refreshSearchText(trx, [values.assetId]);
    });
  }

  private selectScreenshots(ownerId: string) {
    return this.db
      .selectFrom('screenshot')
      .innerJoin('asset', 'asset.id', 'screenshot.assetId')
      .select([
        'screenshot.assetId',
        'screenshot.isScreenshot',
        'screenshot.confidence',
        'screenshot.kind',
        'screenshot.title',
        'screenshot.summary',
        'screenshot.keyPoints',
        'screenshot.tags',
        'screenshot.links',
        'screenshot.language',
        'screenshot.model',
        'screenshot.state',
        'screenshot.analyzedAt',
        'screenshot.reviewedAt',
        'asset.originalFileName',
        'asset.fileCreatedAt',
        'asset.width',
        'asset.height',
        'asset.thumbhash',
      ])
      .select((eb) =>
        jsonArrayFrom(
          eb
            .selectFrom('screenshot_topic_asset')
            .innerJoin('screenshot_topic', 'screenshot_topic.id', 'screenshot_topic_asset.topicId')
            .select([
              'screenshot_topic.id',
              'screenshot_topic.name',
              'screenshot_topic.icon',
              'screenshot_topic.parentId',
            ])
            .whereRef('screenshot_topic_asset.assetId', '=', 'screenshot.assetId')
            .orderBy('screenshot_topic.name'),
        ).as('topics'),
      )
      .where('screenshot.ownerId', '=', ownerId)
      .where('screenshot.isScreenshot', '=', true)
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', 'in', VISIBLE_ASSET_STATES);
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  get(ownerId: string, assetId: string) {
    return this.selectScreenshots(ownerId).where('screenshot.assetId', '=', assetId).executeTakeFirst();
  }

  @GenerateSql({
    params: [
      DummyValue.UUID,
      { states: [ScreenshotState.Inbox], topicId: DummyValue.UUID, query: 'abc', page: 1, size: 50 },
    ],
  })
  async search(ownerId: string, { states, topicId, query, page, size }: ScreenshotSearchOptions) {
    const items = await this.selectScreenshots(ownerId)
      .where('screenshot.state', 'in', states)
      .$if(!!topicId, (qb) =>
        qb.where((eb) =>
          eb.exists(
            eb
              .selectFrom('screenshot_topic_asset')
              .innerJoin('screenshot_topic', 'screenshot_topic.id', 'screenshot_topic_asset.topicId')
              .select('screenshot_topic_asset.topicId')
              .whereRef('screenshot_topic_asset.assetId', '=', 'screenshot.assetId')
              .where((eb) =>
                eb.or([eb('screenshot_topic.id', '=', topicId!), eb('screenshot_topic.parentId', '=', topicId!)]),
              ),
          ),
        ),
      )
      .$if(!!query, (qb) => qb.where('screenshot.searchText', 'like', `%${escapeLike(query!.toLowerCase())}%`))
      .orderBy('asset.fileCreatedAt', 'desc')
      .orderBy('screenshot.assetId', 'desc')
      .limit(size + 1)
      .offset((page - 1) * size)
      .execute();

    return { items: items.slice(0, size), hasNextPage: items.length > size };
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.NUMBER, DummyValue.STRING, DummyValue.DATE] })
  getForReview(ownerId: string, count: number, seed: string, createdBefore: Date) {
    return this.selectScreenshots(ownerId)
      .where('screenshot.state', 'in', [ScreenshotState.Later, ScreenshotState.Inbox])
      .where('asset.fileCreatedAt', '<', createdBefore)
      .orderBy(sql`"screenshot"."state" = ${ScreenshotState.Later}`, 'desc')
      .orderBy(sql`md5("screenshot"."assetId"::text || ${seed})`)
      .limit(count)
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getStateCounts(ownerId: string) {
    return this.db
      .selectFrom('screenshot')
      .innerJoin('asset', 'asset.id', 'screenshot.assetId')
      .select(['screenshot.state', sql<number>`count(*)::int`.as('count')])
      .where('screenshot.ownerId', '=', ownerId)
      .where('screenshot.isScreenshot', '=', true)
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', 'in', VISIBLE_ASSET_STATES)
      .groupBy('screenshot.state')
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getTopicsWithCounts(ownerId: string) {
    return this.db
      .selectFrom('screenshot_topic')
      .leftJoin(
        (eb) =>
          eb
            .selectFrom('screenshot_topic_asset')
            .innerJoin('screenshot_topic as linked', 'linked.id', 'screenshot_topic_asset.topicId')
            .innerJoin('screenshot', 'screenshot.assetId', 'screenshot_topic_asset.assetId')
            .innerJoin('asset', 'asset.id', 'screenshot.assetId')
            .select([
              'linked.id as topicId',
              'linked.parentId',
              'screenshot.assetId',
              'screenshot.state',
              'asset.fileCreatedAt',
            ])
            .where('screenshot.isScreenshot', '=', true)
            .where('asset.deletedAt', 'is', null)
            .where('asset.visibility', 'in', VISIBLE_ASSET_STATES)
            .as('item'),
        (join) =>
          join.on((eb) =>
            eb.or([
              eb('item.topicId', '=', eb.ref('screenshot_topic.id')),
              eb('item.parentId', '=', eb.ref('screenshot_topic.id')),
            ]),
          ),
      )
      .select([
        'screenshot_topic.id',
        'screenshot_topic.parentId',
        'screenshot_topic.name',
        'screenshot_topic.icon',
        'screenshot_topic.source',
        sql<number>`count(distinct "item"."assetId")::int`.as('count'),
        sql<number>`(count(distinct "item"."assetId") filter (where "item"."state" = ${ScreenshotState.Inbox}))::int`.as(
          'inboxCount',
        ),
        sql<
          string[]
        >`coalesce((array_agg("item"."assetId"::text order by "item"."fileCreatedAt" desc) filter (where "item"."assetId" is not null))[1:9], '{}')`.as(
          'coverAssetIds',
        ),
      ])
      .where('screenshot_topic.ownerId', '=', ownerId)
      .groupBy('screenshot_topic.id')
      .orderBy('count', 'desc')
      .orderBy('screenshot_topic.name')
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.UUID], ScreenshotState.Done] })
  async updateState(ownerId: string, assetIds: string[], state: ScreenshotState) {
    if (assetIds.length === 0) {
      return [];
    }

    const rows = await this.db
      .updateTable('screenshot')
      .set({ state, reviewedAt: new Date() })
      .where('screenshot.ownerId', '=', ownerId)
      .where('screenshot.assetId', 'in', assetIds)
      .where('screenshot.isScreenshot', '=', true)
      .returning('screenshot.assetId')
      .execute();
    return rows.map(({ assetId }) => assetId);
  }

  remove(ownerId: string, assetId: string) {
    return this.db.transaction().execute(async (trx) => {
      await this.lockOwner(trx, ownerId);
      await trx
        .updateTable('screenshot')
        .set({ isScreenshot: false, removedAt: new Date() })
        .where('screenshot.ownerId', '=', ownerId)
        .where('screenshot.assetId', '=', assetId)
        .execute();
      await trx.deleteFrom('screenshot_topic_asset').where('screenshot_topic_asset.assetId', '=', assetId).execute();
      await this.deleteEmptyAiTopics(trx, ownerId);
    });
  }

  setTopics(ownerId: string, assetId: string, topicIds: string[]) {
    return this.db.transaction().execute(async (trx) => {
      await this.lockOwner(trx, ownerId);
      await trx.deleteFrom('screenshot_topic_asset').where('screenshot_topic_asset.assetId', '=', assetId).execute();
      await this.linkTopics(
        trx,
        topicIds.map((topicId) => ({ topicId, assetId })),
        ScreenshotTopicSource.User,
      );
      await trx
        .updateTable('screenshot')
        .set({ topicsEditedAt: new Date() })
        .where('screenshot.assetId', '=', assetId)
        .execute();
      await this.deleteEmptyAiTopics(trx, ownerId);
      await this.refreshSearchText(trx, [assetId]);
    });
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getTopic(id: string) {
    return this.db.selectFrom('screenshot_topic').selectAll().where('screenshot_topic.id', '=', id).executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async hasSubtopics(id: string) {
    const child = await this.db
      .selectFrom('screenshot_topic')
      .select('screenshot_topic.id')
      .where('screenshot_topic.parentId', '=', id)
      .limit(1)
      .executeTakeFirst();
    return !!child;
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getTopicAssetIds(id: string) {
    return this.getAssetIdsInTopics(this.db, [id], { withSubtopics: true });
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING] })
  getTopicByName(ownerId: string, name: string) {
    return this.db
      .selectFrom('screenshot_topic')
      .selectAll()
      .where('screenshot_topic.ownerId', '=', ownerId)
      .where(sql`lower("screenshot_topic"."name")`, '=', name.toLowerCase())
      .executeTakeFirst();
  }

  createTopic(topic: Insertable<ScreenshotTopicTable>) {
    return this.db.insertInto('screenshot_topic').values(topic).returningAll().executeTakeFirstOrThrow();
  }

  updateTopic(id: string, topic: Updateable<ScreenshotTopicTable>) {
    return this.db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('screenshot_topic')
        .set(topic)
        .where('screenshot_topic.id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.refreshSearchText(trx, await this.getAssetIdsInTopics(trx, [id], { withSubtopics: true }));
      return updated;
    });
  }

  deleteTopic(ownerId: string, id: string) {
    return this.db.transaction().execute(async (trx) => {
      await this.lockOwner(trx, ownerId);
      const assetIds = await this.getAssetIdsInTopics(trx, [id], { withSubtopics: true });
      await trx.deleteFrom('screenshot_topic').where('screenshot_topic.id', '=', id).execute();
      await this.refreshSearchText(trx, assetIds);
    });
  }

  mergeTopics(ownerId: string, targetId: string, sourceIds: string[]) {
    return this.db.transaction().execute(async (trx) => {
      await this.lockOwner(trx, ownerId);
      const target = await trx
        .updateTable('screenshot_topic')
        .set({ source: ScreenshotTopicSource.User })
        .where('screenshot_topic.id', '=', targetId)
        .returning('screenshot_topic.parentId')
        .executeTakeFirstOrThrow();
      const affectedAssetIds = await this.getAssetIdsInTopics(trx, sourceIds, { withSubtopics: true });
      const directAssetIds = await this.getAssetIdsInTopics(trx, sourceIds, { withSubtopics: false });
      await this.linkTopics(
        trx,
        directAssetIds.map((assetId) => ({ topicId: targetId, assetId })),
        ScreenshotTopicSource.User,
      );

      const targetParentSurvives = !!target.parentId && !sourceIds.includes(target.parentId);
      await trx
        .updateTable('screenshot_topic')
        .set({ parentId: targetParentSurvives ? target.parentId : targetId })
        .where('screenshot_topic.parentId', 'in', sourceIds)
        .where('screenshot_topic.id', '!=', targetId)
        .execute();
      await trx.deleteFrom('screenshot_topic').where('screenshot_topic.id', 'in', sourceIds).execute();
      await this.deleteEmptyAiTopics(trx, ownerId);
      await this.refreshSearchText(trx, affectedAssetIds);
    });
  }

  private async getAssetIdsInTopics(trx: Executor, topicIds: string[], { withSubtopics }: { withSubtopics: boolean }) {
    const rows = await trx
      .selectFrom('screenshot_topic_asset')
      .innerJoin('screenshot_topic', 'screenshot_topic.id', 'screenshot_topic_asset.topicId')
      .select('screenshot_topic_asset.assetId')
      .distinct()
      .where((eb) =>
        eb.or([
          eb('screenshot_topic.id', 'in', topicIds),
          ...(withSubtopics ? [eb('screenshot_topic.parentId', 'in', topicIds)] : []),
        ]),
      )
      .execute();
    return rows.map(({ assetId }) => assetId);
  }

  private async ensureAiTopics(trx: Executor, ownerId: string, topics: ScreenshotTopicInput[]) {
    const parentNames = [...new Set(topics.map(({ parent }) => parent).filter((parent) => parent !== null))];
    const parents = await this.insertAiTopics(
      trx,
      ownerId,
      parentNames.map((name) => ({
        name,
        icon: topics.find(({ parent }) => parent === name)?.icon ?? null,
        parentId: null,
      })),
    );

    const leaves = await this.insertAiTopics(
      trx,
      ownerId,
      topics.map(({ name, parent, icon }) => {
        const parentTopic = parent ? parents.get(parent.toLowerCase()) : undefined;
        return { name, icon, parentId: parentTopic ? (parentTopic.parentId ?? parentTopic.id) : null };
      }),
    );

    return leaves
      .values()
      .map(({ id }) => id)
      .toArray();
  }

  private async insertAiTopics(trx: Executor, ownerId: string, topics: TopicValues[]) {
    if (topics.length === 0) {
      return new Map<string, { id: string; parentId: string | null }>();
    }

    await trx
      .insertInto('screenshot_topic')
      .values(topics.map((topic) => ({ ...topic, ownerId, source: ScreenshotTopicSource.Ai })))
      .onConflict((oc) => oc.doNothing())
      .execute();

    const rows = await trx
      .selectFrom('screenshot_topic')
      .select(['screenshot_topic.id', 'screenshot_topic.name', 'screenshot_topic.parentId'])
      .where('screenshot_topic.ownerId', '=', ownerId)
      .where(
        sql`lower("screenshot_topic"."name")`,
        'in',
        topics.map(({ name }) => name.toLowerCase()),
      )
      .execute();
    return new Map(rows.map(({ id, name, parentId }) => [name.toLowerCase(), { id, parentId }]));
  }

  private async lockOwner(trx: Executor, ownerId: string) {
    await sql`SELECT pg_advisory_xact_lock(${DatabaseLock.ScreenshotTopics}::int, hashtext(${ownerId}))`.execute(trx);
  }

  private async linkTopics(
    trx: Executor,
    links: Array<{ topicId: string; assetId: string }>,
    source: ScreenshotTopicSource,
  ) {
    if (links.length === 0) {
      return;
    }

    await trx
      .insertInto('screenshot_topic_asset')
      .values(links.map((link) => ({ ...link, source })))
      .onConflict((oc) =>
        source === ScreenshotTopicSource.User
          ? oc.columns(['topicId', 'assetId']).doUpdateSet({ source })
          : oc.doNothing(),
      )
      .execute();
  }

  private async deleteEmptyAiTopics(trx: Executor, ownerId: string) {
    await trx
      .deleteFrom('screenshot_topic')
      .where('screenshot_topic.ownerId', '=', ownerId)
      .where('screenshot_topic.source', '=', ScreenshotTopicSource.Ai)
      .where((eb) =>
        eb.not(
          eb.or([
            eb.exists(
              eb
                .selectFrom('screenshot_topic_asset')
                .select('screenshot_topic_asset.assetId')
                .whereRef('screenshot_topic_asset.topicId', '=', 'screenshot_topic.id'),
            ),
            eb.exists(
              eb
                .selectFrom('screenshot_topic as subtopic')
                .select('subtopic.id')
                .whereRef('subtopic.parentId', '=', 'screenshot_topic.id')
                .where((eb) =>
                  eb.or([
                    eb('subtopic.source', '=', ScreenshotTopicSource.User),
                    eb.exists(
                      eb
                        .selectFrom('screenshot_topic_asset as subtopic_asset')
                        .select('subtopic_asset.assetId')
                        .whereRef('subtopic_asset.topicId', '=', 'subtopic.id'),
                    ),
                  ]),
                ),
            ),
          ]),
        ),
      )
      .execute();
  }

  private async refreshSearchText(trx: Executor, assetIds: string[]) {
    if (assetIds.length === 0) {
      return;
    }

    await trx
      .updateTable('screenshot')
      .set({
        searchText: sql<string>`lower(concat_ws(' ',
          "screenshot"."title",
          "screenshot"."summary",
          array_to_string("screenshot"."tags", ' '),
          array_to_string("screenshot"."keyPoints", ' '),
          (
            select string_agg(concat_ws(' ', "parent"."name", "screenshot_topic"."name"), ' ')
            from "screenshot_topic_asset"
            inner join "screenshot_topic" on "screenshot_topic"."id" = "screenshot_topic_asset"."topicId"
            left join "screenshot_topic" as "parent" on "parent"."id" = "screenshot_topic"."parentId"
            where "screenshot_topic_asset"."assetId" = "screenshot"."assetId"
          )
        ))`,
      })
      .where('screenshot.assetId', 'in', assetIds)
      .execute();
  }
}
