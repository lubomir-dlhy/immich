import request from 'supertest';
import { ScreenshotController } from 'src/controllers/screenshot.controller.js';
import { ScreenshotState } from 'src/enum.js';
import { ScreenshotService } from 'src/services/screenshot.service.js';
import { factory } from 'test/small.factory.js';
import { ControllerContext, controllerSetup, mockBaseService } from 'test/utils.js';

describe(ScreenshotController.name, () => {
  let ctx: ControllerContext;
  const service = mockBaseService(ScreenshotService);

  beforeAll(async () => {
    ctx = await controllerSetup(ScreenshotController, [{ provide: ScreenshotService, useValue: service }]);
    return () => ctx.close();
  });

  beforeEach(() => {
    service.resetAllMocks();
    ctx.reset();
  });

  describe('GET /screenshots', () => {
    it('should be an authenticated route', async () => {
      await request(ctx.getHttpServer()).get('/screenshots');
      expect(ctx.authenticate).toHaveBeenCalled();
    });

    it('should apply query defaults', async () => {
      await request(ctx.getHttpServer()).get('/screenshots');
      expect(service.search).toHaveBeenCalledWith(undefined, { page: 1, size: 50 });
    });

    it('should reject an invalid state', async () => {
      const { status } = await request(ctx.getHttpServer()).get('/screenshots').query({ state: 'unknown' });
      expect(status).toBe(400);
    });

    it('should reject a page size above 200', async () => {
      const { status } = await request(ctx.getHttpServer()).get('/screenshots').query({ size: 201 });
      expect(status).toBe(400);
    });
  });

  describe('GET /screenshots/review', () => {
    it('should default the count to 6', async () => {
      await request(ctx.getHttpServer()).get('/screenshots/review');
      expect(service.getReview).toHaveBeenCalledWith(undefined, { count: 6 });
    });
  });

  describe('GET /screenshots/:assetId', () => {
    it('should require a valid asset id', async () => {
      const { status } = await request(ctx.getHttpServer()).get('/screenshots/not-a-uuid');
      expect(status).toBe(400);
    });
  });

  describe('PUT /screenshots', () => {
    it('should require asset ids', async () => {
      const { status } = await request(ctx.getHttpServer())
        .put('/screenshots')
        .send({ assetIds: [], state: ScreenshotState.Done });
      expect(status).toBe(400);
    });

    it('should update the state of multiple screenshots', async () => {
      const assetIds = [factory.uuid()];
      const { status } = await request(ctx.getHttpServer())
        .put('/screenshots')
        .send({ assetIds, state: ScreenshotState.Done });
      expect(status).toBe(204);
      expect(service.updateAll).toHaveBeenCalledWith(undefined, { assetIds, state: ScreenshotState.Done });
    });
  });

  describe('POST /screenshots/topics', () => {
    it('should require a name', async () => {
      const { status } = await request(ctx.getHttpServer()).post('/screenshots/topics').send({ name: '  ' });
      expect(status).toBe(400);
    });
  });

  describe('POST /screenshots/topics/:id/merge', () => {
    it('should require topic ids', async () => {
      const { status } = await request(ctx.getHttpServer())
        .post(`/screenshots/topics/${factory.uuid()}/merge`)
        .send({ ids: [] });
      expect(status).toBe(400);
    });
  });
});
