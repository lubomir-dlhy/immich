import { Kysely } from 'kysely';
import { AssetType, AssetVisibility } from 'src/enum.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { mediumFactory, newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const options = { minAssetsPerField: 5, maxFields: 12 };

const setup = () => {
  const { ctx } = newMediumService(BaseService, {
    database: defaultDatabase,
    real: [],
    mock: [LoggingRepository],
  });
  return { ctx, sut: ctx.get(AssetRepository) };
};

type Context = ReturnType<typeof setup>['ctx'];
type AssetOverrides = Omit<Parameters<Context['newAsset']>[0], 'ownerId'>;

const newCityAssets = async (
  ctx: Context,
  ownerId: string,
  city: string | null,
  count: number,
  overrides: AssetOverrides = {},
) => {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const { asset } = await ctx.newAsset({ ...overrides, ownerId });
    await ctx.newExif({ assetId: asset.id, city });
    ids.push(asset.id);
  }
  return ids;
};

const growPastSmallLibrary = async (ctx: Context, ownerId: string) => {
  const assets = Array.from({ length: 3000 }, () => mediumFactory.assetInsert({ ownerId }));
  for (let i = 0; i < assets.length; i += 500) {
    await ctx.get(AssetRepository).createAll(assets.slice(i, i + 500));
  }
};

const newLibrary = async (size: string) => {
  const { ctx, sut } = setup();
  const { user } = await ctx.newUser();
  if (size === 'large') {
    await growPastSmallLibrary(ctx, user.id);
  }
  const { user: otherUser } = await ctx.newUser();
  const getCities = async () => {
    const { items } = await sut.getAssetIdByCity(user.id, options);
    return items;
  };
  return { ctx, user, otherUser, getCities, prefix: user.id };
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe('AssetRepository.getAssetIdByCity', () => {
  for (const library of ['small', 'large']) {
    describe(`${library} library`, () => {
      it('should list a city from the fifth photo on', async () => {
        const { ctx, user, getCities, prefix } = await newLibrary(library);
        await newCityAssets(ctx, user.id, `${prefix} four`, 4);
        const five = await newCityAssets(ctx, user.id, `${prefix} five`, 5);
        await newCityAssets(ctx, user.id, null, 5);

        const cities = await getCities();

        expect(cities).toEqual([{ data: expect.any(String), value: `${prefix} five` }]);
        expect(five).toContain(cities[0].data);
      });

      it('should count photos of every user but only return own photos', async () => {
        const { ctx, user, otherUser, getCities, prefix } = await newLibrary(library);
        const [shared] = await newCityAssets(ctx, user.id, `${prefix} shared`, 1);
        await newCityAssets(ctx, otherUser.id, `${prefix} shared`, 4);
        await newCityAssets(ctx, otherUser.id, `${prefix} foreign`, 5);

        await expect(getCities()).resolves.toEqual([{ data: shared, value: `${prefix} shared` }]);
      });

      it('should count hidden photos but only return visible images', async () => {
        const { ctx, user, getCities, prefix } = await newLibrary(library);
        const hidden: AssetOverrides[] = [
          { visibility: AssetVisibility.Archive },
          { visibility: AssetVisibility.Locked },
          { deletedAt: new Date() },
          { type: AssetType.Video },
        ];
        for (const [i, overrides] of hidden.entries()) {
          await newCityAssets(ctx, user.id, `${prefix} mixed`, 1, overrides);
          await newCityAssets(ctx, user.id, `${prefix} hidden ${i}`, 5, overrides);
        }
        const [visible] = await newCityAssets(ctx, user.id, `${prefix} mixed`, 1);

        await expect(getCities()).resolves.toEqual([{ data: visible, value: `${prefix} mixed` }]);
      });

      it('should return the first twelve cities in order', async () => {
        const { ctx, user, getCities, prefix } = await newLibrary(library);
        const names = Array.from({ length: 13 }, (_, i) => `${prefix} ${String.fromCodePoint(97 + i)}`);
        for (const name of names.toReversed()) {
          await newCityAssets(ctx, user.id, name, 5);
        }

        const cities = await getCities();

        expect(cities.map(({ value }) => value)).toEqual(names.slice(0, 12));
      });
    });
  }

  it('should not read photos of other users for a small library', async () => {
    const { ctx, sut } = setup();
    const { user } = await ctx.newUser();
    const { user: otherUser } = await ctx.newUser();
    await newCityAssets(ctx, user.id, `${user.id} home`, 5);
    await growPastSmallLibrary(ctx, otherUser.id);

    const execute = vi.spyOn(ctx.database.getExecutor(), 'executeQuery');
    await sut.getAssetIdByCity(user.id, options);

    const queries = execute.mock.calls.map(([query]) => query.sql);
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.join('\n')).not.toContain('group by');
  });
});
