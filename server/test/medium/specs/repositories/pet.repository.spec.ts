import { Insertable, Kysely } from 'kysely';
import { AssetType, JobStatus } from 'src/enum.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PetRepository } from 'src/repositories/pet.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetPetTable } from 'src/schema/tables/asset-pet.table.js';
import { PetService } from 'src/services/pet.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { newUuid } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

const embedding = `[${Array.from({ length: 512 }, (_, index) => (index === 0 ? 1 : 0))}]`;

let database: Kysely<DB>;

const setup = () => {
  const { ctx, sut: service } = newMediumService(PetService, {
    database,
    real: [PetRepository],
    mock: [LoggingRepository],
  });
  const sut = ctx.get(PetRepository);

  const newPet = (ownerId: string) => sut.create({ ownerId, name: 'Rex', species: 'dog' });

  const newSighting = async (dto: Partial<Insertable<AssetPetTable>> & { assetId: string; trackId: string }) => {
    const id = newUuid();
    const sighting = {
      id,
      petId: null,
      imageWidth: 100,
      imageHeight: 100,
      boundingBoxX1: 0,
      boundingBoxY1: 0,
      boundingBoxX2: 10,
      boundingBoxY2: 10,
      detectionScore: 0.9,
      species: 'dog',
      ...dto,
    };
    await sut.refreshAssetPets(dto.assetId, [sighting], [{ petAssetId: id, embedding }], []);
    return id;
  };

  const newTrack = async (ownerId: string, rows: Array<{ petId?: string; isRejected?: boolean }>) => {
    const { asset } = await ctx.newAsset({ ownerId, type: AssetType.Video });
    const trackId = newUuid();
    const ids: string[] = [];
    for (const row of rows) {
      ids.push(await newSighting({ assetId: asset.id, trackId, ...row }));
    }
    return { asset, ids };
  };

  const getShared = async (options: Parameters<PetRepository['getSightingsForSharedRecognition']>[0]) => {
    const ids: string[] = [];
    for await (const { id } of sut.getSightingsForSharedRecognition(options)) {
      ids.push(id);
    }
    return ids.toSorted();
  };

  return { ctx, service, sut, newPet, newSighting, newTrack, getShared };
};

beforeAll(async () => {
  database = await getKyselyDB();
});

describe(PetRepository.name, () => {
  describe('getSightingsForSharedRecognition', () => {
    it('skips only tracks that already have one pet with a feature photo', async () => {
      const { ctx, sut, newPet, newSighting, newTrack, getShared } = setup();
      const { user: owner } = await ctx.newUser();
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: owner.id, sharedWithId: partner.id });
      const pet = await newPet(owner.id);
      const otherPet = await newPet(owner.id);
      const petWithoutFeature = await newPet(owner.id);

      const settled = await newTrack(owner.id, [{ petId: pet.id }, { petId: pet.id, isRejected: true }]);
      await sut.update({ id: pet.id, featurePetAssetId: settled.ids[0] });
      await sut.update({ id: otherPet.id, featurePetAssetId: settled.ids[0] });

      const unassigned = await newTrack(owner.id, [{}]);
      const mixed = await newTrack(owner.id, [{ petId: pet.id }, { petId: otherPet.id }]);
      const partial = await newTrack(owner.id, [{ petId: pet.id }, {}]);
      const rejectedWithoutPet = await newTrack(owner.id, [{ petId: pet.id }, { isRejected: true }]);
      const withoutFeature = await newTrack(owner.id, [{ petId: petWithoutFeature.id }]);

      const expected = [unassigned, mixed, partial, withoutFeature].flatMap(({ ids }) => ids);
      expected.push(rejectedWithoutPet.ids[0]);
      await expect(getShared({ ownerId: owner.id })).resolves.toEqual(expected.toSorted());

      const added = await newSighting({ assetId: settled.asset.id, trackId: newUuid() });
      await expect(getShared({ assetIds: [settled.asset.id] })).resolves.toEqual([added]);
    });

    it('skips a track only when its job changes nothing for the owner, album members and partners', async () => {
      const { ctx, service, sut, newPet, newTrack, getShared } = setup();
      const { user: owner } = await ctx.newUser();
      const { user: member } = await ctx.newUser();
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: owner.id, sharedWithId: partner.id });

      const pet = await newPet(owner.id);
      const { asset, ids } = await newTrack(owner.id, [{ petId: pet.id }, { petId: pet.id }]);
      await sut.update({ id: pet.id, featurePetAssetId: ids[0] });
      const { album } = await ctx.newAlbum({ ownerId: owner.id }, [asset.id]);
      await ctx.newAlbumUser({ albumId: album.id, userId: member.id });
      for (const viewer of [member, partner]) {
        const viewerPet = await newPet(viewer.id);
        const own = await newTrack(viewer.id, [{ petId: viewerPet.id }]);
        await sut.update({ id: viewerPet.id, featurePetAssetId: own.ids[0] });
      }

      const getState = async () => ({
        sightings: await database
          .selectFrom('asset_pet')
          .select(['id', 'petId', 'isRejected'])
          .where('assetId', '=', asset.id)
          .orderBy('id')
          .execute(),
        links: await database.selectFrom('asset_pet_identity').selectAll().where('petAssetId', 'in', ids).execute(),
        pet: await database.selectFrom('pet').select('featurePetAssetId').where('id', '=', pet.id).execute(),
      });
      const before = await getState();

      await expect(getShared({ assetIds: [asset.id] })).resolves.toEqual([]);

      vi.spyOn(service, 'getConfig').mockResolvedValue({
        machineLearning: { enabled: true, petRecognition: { enabled: true, maxDistance: 0.2, minPets: 1 } },
      } as never);
      for (const id of ids) {
        await expect(service.handleRecognizePet({ id, deferred: false })).resolves.toBe(JobStatus.Success);
      }
      await expect(getState()).resolves.toEqual(before);
    });
  });
});
