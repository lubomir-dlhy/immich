import PurchaseInfo from '#lib/components/shared-components/side-bar/PurchaseInfo.svelte';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { factory } from '#test/common/factories.ts';
import { test } from '#test/unit/fixtures.ts';
import { expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';

test('animates the supporter badge with transform only', async ({ data }) => {
  data.user.license = factory.license();
  data.updatePreferences({ purchase: { showSupportBadge: true } });
  await authManager.load();
  await render(PurchaseInfo);

  const animations = page.getByRole('link').element().getAnimations({ subtree: true });
  expect(animations).toHaveLength(1);

  const [keyframe] = (animations[0].effect as KeyframeEffect).getKeyframes();
  expect(keyframe).toHaveProperty('transform');
  expect(keyframe).not.toHaveProperty('backgroundPositionX');
});
