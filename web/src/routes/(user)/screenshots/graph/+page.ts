import { queryClient } from '#lib/queries/client.ts';
import { getScreenshotCollectionQuery, getScreenshotOverviewQuery } from '#lib/queries/screenshot.query.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { ScreenshotState } from '@immich/sdk';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);

  await Promise.all([
    queryClient.query({ ...getScreenshotOverviewQuery(), staleTime: 0 }),
    ...Object.values(ScreenshotState).map((state) =>
      queryClient.query({ ...getScreenshotCollectionQuery(state), staleTime: 0 }),
    ),
  ]);
  const $t = await getFormatter();

  return {
    meta: {
      title: $t('screenshot_graph'),
    },
  };
}) satisfies PageLoad;
