<script lang="ts">
  import { toScreenshotLinks } from '#lib/utils/screenshot-utils.ts';
  import { Icon } from '@immich/ui';
  import { mdiOpenInNew } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    links: string[];
  };

  const { links }: Props = $props();

  const items = $derived(toScreenshotLinks(links));
</script>

{#if items.length > 0}
  <ul class="flex flex-wrap gap-1.5" aria-label={$t('links')}>
    {#each items as link (link.href)}
      <li class="max-w-full">
        <a
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          title={link.href}
          class="inline-flex max-w-full items-center gap-1 rounded-full border border-light-300 px-2.5 py-1 text-xs text-primary transition-colors outline-none hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-primary"
        >
          <span class="truncate">{link.label}</span>
          <Icon icon={mdiOpenInNew} size="12" class="shrink-0" aria-hidden />
        </a>
      </li>
    {/each}
  </ul>
{/if}
