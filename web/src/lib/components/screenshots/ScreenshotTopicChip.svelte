<script lang="ts">
  import { ContextMenuButton, type ActionItem } from '@immich/ui';
  import { t } from 'svelte-i18n';

  type Props = {
    name: string;
    icon?: string | null;
    inboxCount?: number;
    selected: boolean;
    label?: string;
    menuItems?: ActionItem[];
    onSelect: () => void;
  };

  const { name, icon, inboxCount = 0, selected, label, menuItems = [], onSelect }: Props = $props();

  const revealInStrip = (chip: HTMLElement) => {
    const strip = chip.parentElement;
    if (!selected || !strip) {
      return;
    }
    const stripBox = strip.getBoundingClientRect();
    const chipBox = chip.getBoundingClientRect();
    strip.scrollBy({ left: chipBox.left - stripBox.left - (stripBox.width - chipBox.width) / 2 });
  };
</script>

<div
  {@attach revealInStrip}
  class={[
    'flex h-9 shrink-0 items-center rounded-full text-sm transition-colors',
    selected ? 'bg-primary/10 text-primary' : 'text-dark hover:bg-subtle',
    menuItems.length > 0 && 'pe-1',
  ]}
>
  <button
    type="button"
    class={[
      'flex h-full items-center gap-1.5 rounded-full ps-3 outline-none focus-visible:ring-2 focus-visible:ring-primary',
      menuItems.length > 0 ? 'pe-1' : 'pe-3',
    ]}
    aria-pressed={selected}
    aria-label={label}
    onclick={onSelect}
  >
    {#if icon}
      <span aria-hidden="true">{icon}</span>
    {/if}
    <span>{name}</span>
    {#if inboxCount > 0}
      <span class="text-xs text-light-600">
        {$t('screenshot_topic_new_count', { values: { count: inboxCount } })}
      </span>
    {/if}
  </button>
  {#if menuItems.length > 0}
    <ContextMenuButton
      items={menuItems}
      size="tiny"
      aria-label={$t('screenshot_topic_options', { values: { name } })}
    />
  {/if}
</div>
