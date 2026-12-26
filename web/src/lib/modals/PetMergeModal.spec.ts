import { test } from '#test/unit/fixtures.ts';
import type { PetResponseDto } from '@immich/sdk';
import { expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import PetMergeModal from './PetMergeModal.svelte';

const pet = (id: string, name: string) => ({ id, name, species: 'dog', isHidden: false }) as unknown as PetResponseDto;

test('merges only into a pet the user picked', async ({ api, settle }) => {
  const source = pet('pet-source', 'Bella');
  const target = pet('pet-target', 'Rocky');
  api.on({ mergePets: () => ({ json: target }) });
  const onClose = vi.fn();
  await render(PetMergeModal, { source, candidates: [target, pet('pet-other', 'Luna')], onClose });

  const submit = page.getByRole('button', { name: 'merge_pets' });
  await expect.element(submit).toBeDisabled();

  await page.getByRole('button', { name: 'Rocky' }).click();
  await submit.click();
  await settle();

  expect(api.mergePets).toHaveBeenCalledWith({ params: { id: target.id }, body: { ids: [source.id] } });
  expect(onClose).toHaveBeenCalledWith(target);
});
