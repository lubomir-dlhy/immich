import { Kysely, sql } from 'kysely';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { DB } from 'src/schema/index.js';
import { getKyselyDB } from 'test/utils.js';

let database: Kysely<DB>;

beforeAll(async () => {
  database = await getKyselyDB();
});

afterAll(async () => {
  await database.destroy();
});

describe(DatabaseRepository.name, () => {
  describe('runMigrations', () => {
    it('should apply an upstream migration that sorts before applied fork migrations', async () => {
      const migration = '1797515777101-RemoveAssetReplacePermission';
      await sql`DELETE FROM "kysely_migrations" WHERE "name" = ${migration}`.execute(database);

      const sut = new DatabaseRepository(database, LoggingRepository.create(), new ConfigRepository());

      await expect(sut.runMigrations()).resolves.toBe(1);
      const { rows } = await sql`SELECT "name" FROM "kysely_migrations" WHERE "name" = ${migration}`.execute(database);
      expect(rows).toHaveLength(1);
    });
  });
});
