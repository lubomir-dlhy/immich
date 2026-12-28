import { CompiledQuery, Kysely, sql } from 'kysely';
import { VectorIndex } from 'src/enum.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { FaceEmbeddingSearch, SearchRepository } from 'src/repositories/search.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { MediumTestContext, newMediumService } from 'test/medium.factory.js';
import { newUuid } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

const LIBRARY_SIZE = 2000;

type PlanNode = { 'Index Name'?: string; 'Actual Rows': number; Plans?: PlanNode[] };

let database: Kysely<DB>;

const setup = () => {
  const { ctx } = newMediumService(BaseService, { database, real: [SearchRepository], mock: [LoggingRepository] });
  return { ctx, sut: ctx.get(SearchRepository) };
};

const randomEmbedding = () => JSON.stringify(Array.from({ length: 512 }, () => Math.random() - 0.5));

// two directions mixed by angle, so the distance to angle 0 is about 1 - cos(angle)
const embeddingAt = (angle: number) =>
  JSON.stringify(
    Array.from({ length: 512 }, (_, i) => (i % 2 === 0 ? Math.cos(angle) : Math.sin(angle)) * (1 + (i >> 1) / 256)),
  );

const newFace = async (
  ctx: MediumTestContext,
  dto: { ownerId: string; embedding: string; personGroupId?: string; deletedAt?: Date },
) => {
  const { asset } = await ctx.newAsset({ ownerId: dto.ownerId, deletedAt: dto.deletedAt });
  const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId: dto.personGroupId });
  await sql`
    insert into face_search ("faceId", embedding)
    values (${assetFace.id}, l2_normalize(${dto.embedding}::vector)::halfvec)
  `.execute(database);
  return assetFace.id!;
};

const distancesTo = async (embedding: string, ids: string[]) => {
  const { rows } = await sql<{ id: string; distance: number }>`
    select "faceId" as id, (embedding <=> ${embedding}) + 0 as distance from face_search
    where "faceId" = any(${`{${ids}}`}::uuid[])
    order by 2
  `.execute(database);
  return rows;
};

const countIndexRows = async (options: FaceEmbeddingSearch) => {
  const queries: CompiledQuery[] = [];
  const captured = database.withPlugin({
    transformQuery: ({ node, queryId }) => {
      queries.push(database.getExecutor().compileQuery(node, queryId));
      return node;
    },
    transformResult: ({ result }) => Promise.resolve(result),
  });
  await new SearchRepository(captured).searchFaces(options);

  const sumRows = (node: PlanNode): number => {
    const rows = node['Index Name'] === VectorIndex.Face ? node['Actual Rows'] : 0;
    return rows + (node.Plans ?? []).reduce((sum, plan) => sum + sumRows(plan), 0);
  };

  return database.transaction().execute(async (trx) => {
    await sql`set local enable_seqscan = off`.execute(trx);
    await sql`set local enable_sort = off`.execute(trx);
    let total = 0;
    for (const query of queries) {
      if (!query.sql.includes('face_search')) {
        await trx.executeQuery(query);
        continue;
      }
      const { rows } = await trx.executeQuery<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
        CompiledQuery.raw(`explain (analyze, format json) ${query.sql}`, [...query.parameters]),
      );
      total += sumRows(rows[0]['QUERY PLAN'][0].Plan);
    }
    return total;
  });
};

beforeAll(async () => {
  database = await getKyselyDB();
  const { ctx } = setup();
  const { user } = await ctx.newUser();
  await sql`
    with assets as (
      insert into asset ("ownerId", type, "originalPath", "fileCreatedAt", "fileModifiedAt", "localDateTime", checksum, "checksumAlgorithm", "originalFileName")
      select ${user.id}, 'IMAGE', '/' || n, now(), now(), now(), decode(md5(n::text), 'hex'), 'sha1', n || '.jpg'
      from generate_series(1, ${sql.lit(LIBRARY_SIZE)}) n
      returning id
    ), faces as (
      insert into asset_face ("assetId") select id from assets returning id
    )
    select count(*) from faces
  `.execute(database);
  await sql`
    insert into face_search ("faceId", embedding)
    select id, l2_normalize((select array_agg(random() - 0.5) from generate_series(1, 512) where asset_face.id is not null)::real[]::vector)::halfvec
    from asset_face
  `.execute(database);
  await sql`analyze`.execute(database);
}, 60_000);

describe('searchFaces', () => {
  it('should not walk the faces of other users when there are too few matches', async () => {
    const { ctx } = setup();
    const { user } = await ctx.newUser();
    const embedding = randomEmbedding();
    await newFace(ctx, { ownerId: user.id, embedding });

    await expect(
      countIndexRows({ clusterGroupId: user.clusterGroupId, embedding, numResults: 3, maxDistance: 0.5 }),
    ).resolves.toBe(0);
  });

  it('should return every match in order, including one exactly at the limit', async () => {
    const { ctx, sut } = setup();
    const { user } = await ctx.newUser();
    const { user: relative } = await ctx.newUser({ clusterGroupId: user.clusterGroupId });
    const { user: stranger } = await ctx.newUser();
    const embedding = embeddingAt(0);
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) {
      ids.push(await newFace(ctx, { ownerId: i % 2 ? user.id : relative.id, embedding: embeddingAt(i * 0.035) }));
    }
    await newFace(ctx, { ownerId: stranger.id, embedding });
    await newFace(ctx, { ownerId: user.id, embedding, deletedAt: new Date() });

    const expected = await distancesTo(embedding, ids);
    const options = { clusterGroupId: user.clusterGroupId, embedding, numResults: 100 };
    for (const [i, { distance }] of expected.entries()) {
      const faces = await sut.searchFaces({ ...options, maxDistance: distance });
      expect(faces.map(({ id, distance }) => ({ id, distance }))).toEqual(expected.slice(0, i + 1));
    }

    await expect(sut.searchFaces({ ...options, maxDistance: 2 })).resolves.toHaveLength(ids.length);
    await expect(sut.searchFaces({ ...options, numResults: 1, maxDistance: 2 })).resolves.toHaveLength(1);
    await expect(sut.searchFaces({ ...options, numResults: 2 ** 31 - 1, maxDistance: 2 })).resolves.toHaveLength(40);
  });

  it('should only return faces with a person who was born by then', async () => {
    const { ctx, sut } = setup();
    const { user } = await ctx.newUser();
    const embedding = embeddingAt(0);
    const { result: adult } = await ctx.newPerson({ ownerId: user.id, birthDate: new Date('1980-01-01') });
    const { result: child } = await ctx.newPerson({ ownerId: user.id, birthDate: new Date('2020-01-01') });
    await newFace(ctx, { ownerId: user.id, embedding });
    await newFace(ctx, { ownerId: user.id, embedding: embeddingAt(0.1), personGroupId: child.personGroupId });
    const id = await newFace(ctx, {
      ownerId: user.id,
      embedding: embeddingAt(0.2),
      personGroupId: adult.personGroupId,
    });

    const options = {
      clusterGroupId: user.clusterGroupId,
      embedding,
      numResults: 1,
      maxDistance: 0.5,
      hasPerson: true,
    };
    await expect(sut.searchFaces({ ...options, minBirthDate: new Date('2010-01-01') })).resolves.toEqual([
      expect.objectContaining({ id, personGroupId: adult.personGroupId }),
    ]);
    await expect(sut.searchFaces({ ...options, clusterGroupId: newUuid() })).resolves.toEqual([]);
  });
});
