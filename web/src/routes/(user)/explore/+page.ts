import { memoryManager } from '#lib/managers/memory-manager.svelte.ts';
import { queryClient } from '#lib/queries/client.ts';
import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
import { getAllPeopleQuery } from '#lib/queries/person.query.ts';
import { getScreenshotsForReviewQuery, screenshotReviewCount } from '#lib/queries/screenshot.query.ts';
import { getExploreDataQuery } from '#lib/queries/search.query.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { getPets } from '@immich/sdk';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  memoryManager.applyPreferences();

  const loadScreenshotsForReview = async () => {
    const config = await queryClient.query(getUserConfigQuery());
    if (config.screenshotAnalysis.enabled) {
      await queryClient.query({ ...getScreenshotsForReviewQuery(screenshotReviewCount), staleTime: 0 });
    }
  };

  const [memories, pets] = await Promise.all([
    memoryManager.loadMemories(),
    getPets(),
    queryClient.query({ ...getAllPeopleQuery({ withHidden: false }), staleTime: 0 }),
    queryClient.query({ ...getExploreDataQuery(), staleTime: 0 }),
    loadScreenshotsForReview(),
  ]);
  const $t = await getFormatter();

  return {
    memories,
    pets,
    meta: {
      title: $t('explore'),
    },
  };
}) satisfies PageLoad;
