import { queryClient } from '#lib/queries/client.ts';
import { getScreenshotOverviewQuery, searchScreenshotsQuery } from '#lib/queries/screenshot.query.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { parseScreenshotFilter } from '#lib/utils/screenshot-utils.ts';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);

  const filter = parseScreenshotFilter(url.searchParams);
  await Promise.all([
    queryClient.query({ ...getScreenshotOverviewQuery(), staleTime: 0 }),
    queryClient.prefetchInfiniteQuery({ ...searchScreenshotsQuery(filter), staleTime: 0 }),
  ]);
  const $t = await getFormatter();

  return {
    meta: {
      title: $t('screenshots'),
    },
  };
}) satisfies PageLoad;
