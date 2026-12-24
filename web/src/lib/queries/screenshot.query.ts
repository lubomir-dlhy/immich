import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { asMutation, queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import { patchScreenshotData, updateScreenshotCacheEntry } from '#lib/utils/screenshot-utils.ts';
import {
  analyzeScreenshot,
  analyzeScreenshotTopic,
  createScreenshotTopic,
  deleteAssets,
  deleteScreenshotTopic,
  getScreenshot,
  getScreenshotOverview,
  getScreenshotsForReview,
  isHttpError,
  mergeScreenshotTopics,
  removeScreenshot,
  restoreAssets,
  searchScreenshots,
  updateScreenshot,
  updateScreenshotTopic,
  type ScreenshotResponseDto,
  type ScreenshotState,
} from '@immich/sdk';
import { infiniteQueryOptions, queryOptions } from '@tanstack/svelte-query';
import { uniqBy } from 'lodash-es';

type ScreenshotSearchParams = Omit<Parameters<typeof searchScreenshots>[0], 'page'>;

export const screenshotPageSize = 30;
export const screenshotCollectionPageSize = 200;
export const screenshotReviewCount = 6;

const invalidateScreenshots = () => queryClient.invalidateQueries({ queryKey: QueryKeys.screenshots() });
const invalidateOverview = () => queryClient.invalidateQueries({ queryKey: QueryKeys.screenshotOverview() });

const replaceCachedScreenshot = (screenshot: ScreenshotResponseDto) =>
  queryClient.setQueriesData({ queryKey: QueryKeys.screenshots() }, (data: unknown) =>
    patchScreenshotData(data, screenshot.assetId, screenshot),
  );

export const getScreenshotOverviewQuery = () =>
  queryOptions({
    queryKey: QueryKeys.screenshotOverview(),
    queryFn: ({ signal }) => getScreenshotOverview({ signal }),
  });

export const searchScreenshotsQuery = (params: ScreenshotSearchParams) =>
  infiniteQueryOptions({
    queryKey: QueryKeys.screenshotPages(params),
    queryFn: ({ pageParam, signal }) =>
      searchScreenshots({ size: screenshotPageSize, ...params, page: pageParam }, { signal }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: ({ hasNextPage }, pages) => (hasNextPage ? pages.length + 1 : undefined),
  });

export const getScreenshotCollectionQuery = (state: ScreenshotState) =>
  queryOptions({
    queryKey: QueryKeys.screenshotCollection({ state }),
    queryFn: async ({ signal }) => {
      const items: ScreenshotResponseDto[] = [];
      for (let page = 1, hasNextPage = true; hasNextPage; page++) {
        const response = await searchScreenshots({ state, page, size: screenshotCollectionPageSize }, { signal });
        items.push(...(response.items ?? []));
        hasNextPage = response.hasNextPage;
      }
      return uniqBy(items, 'assetId');
    },
  });

export const getScreenshotsForReviewQuery = (count?: number) =>
  queryOptions({
    queryKey: QueryKeys.screenshotReview({ count }),
    queryFn: ({ signal }) => getScreenshotsForReview({ count }, { signal }),
  });

export const getScreenshotQuery = (assetId: string) =>
  queryOptions({
    queryKey: QueryKeys.screenshot({ id: assetId }),
    queryFn: async ({ signal }) => {
      try {
        return await getScreenshot({ assetId }, { signal });
      } catch (error) {
        if (isHttpError(error) && error.status === 404) {
          return null;
        }
        throw error;
      }
    },
  });

const setScreenshotState = ({ screenshot, state }: { screenshot: ScreenshotResponseDto; state: ScreenshotState }) =>
  updateScreenshot({ assetId: screenshot.assetId, screenshotUpdateDto: { state } });

export const setScreenshotStateMutation = () =>
  asMutation(setScreenshotState, {
    onMutate: async ([{ screenshot, state }]) => {
      await queryClient.cancelQueries({ queryKey: QueryKeys.screenshots() });
      queryClient.setQueriesData({ queryKey: QueryKeys.screenshots() }, (data: unknown) =>
        updateScreenshotCacheEntry(data, screenshot, state),
      );
    },
    onSuccess: (response) => {
      replaceCachedScreenshot(response);
      return invalidateOverview();
    },
    onError: () => invalidateScreenshots(),
    meta: { error: { toast: 'errors.unable_to_update_screenshot' } },
  });

export const setScreenshotTopicsMutation = () =>
  asMutation(
    ({ assetId, topicIds }: { assetId: string; topicIds: string[] }) =>
      updateScreenshot({ assetId, screenshotUpdateDto: { topicIds } }),
    {
      onSuccess: (response) => {
        replaceCachedScreenshot(response);
        return invalidateOverview();
      },
      meta: { error: { toast: 'errors.unable_to_update_screenshot' } },
    },
  );

export const analyzeScreenshotMutation = () =>
  asMutation(analyzeScreenshot, {
    meta: {
      success: { toast: 'screenshot_analysis_queued' },
      error: { toast: 'errors.unable_to_analyse_screenshot' },
    },
  });

export const analyzeScreenshotTopicMutation = () =>
  asMutation(analyzeScreenshotTopic, {
    meta: {
      success: { toast: 'screenshot_topic_analysis_queued' },
      error: { toast: 'errors.unable_to_analyse_screenshot' },
    },
  });

export const createScreenshotTopicMutation = () =>
  asMutation(createScreenshotTopic, {
    onSuccess: invalidateScreenshots,
    meta: { error: { toast: 'errors.unable_to_save_screenshot_topic' } },
  });

export const updateScreenshotTopicMutation = () =>
  asMutation(updateScreenshotTopic, {
    onSuccess: invalidateScreenshots,
    meta: { error: { toast: 'errors.unable_to_save_screenshot_topic' } },
  });

export const mergeScreenshotTopicsMutation = () =>
  asMutation(mergeScreenshotTopics, {
    onSuccess: invalidateScreenshots,
    meta: {
      success: { toast: 'screenshot_topics_merged' },
      error: { toast: 'errors.unable_to_save_screenshot_topic' },
    },
  });

export const deleteScreenshotTopicMutation = () =>
  asMutation(deleteScreenshotTopic, {
    onSuccess: invalidateScreenshots,
    meta: {
      success: { toast: 'screenshot_topic_deleted' },
      error: { toast: 'errors.unable_to_delete_screenshot_topic' },
    },
  });

export const removeScreenshotMutation = () =>
  asMutation(removeScreenshot, {
    onSuccess: invalidateScreenshots,
    meta: {
      success: { toast: 'screenshot_removed' },
      error: { toast: 'errors.unable_to_remove_screenshot' },
    },
  });

export const trashScreenshotMutation = () =>
  asMutation(deleteAssets, {
    onSuccess: (_, [{ assetBulkDeleteDto }]) => {
      eventManager.emit('AssetsDelete', assetBulkDeleteDto.ids);
      return invalidateScreenshots();
    },
    meta: { error: { toast: 'errors.unable_to_delete_assets' } },
  });

export const restoreTrashedScreenshotMutation = () =>
  asMutation(restoreAssets, {
    onSuccess: invalidateScreenshots,
    meta: { error: { toast: 'errors.unable_to_restore_assets' } },
  });
