<script lang="ts">
  import { handleError } from '#lib/utils/handle-error.ts';
  import {
    loadTopicIconLibrary,
    searchTopicIcons,
    type TopicIcon,
    type TopicIconCategory,
    type TopicIconLibrary,
  } from '#lib/utils/topic-icons.ts';
  import { Icon, Input } from '@immich/ui';
  import {
    mdiAirplane,
    mdiBasketball,
    mdiEmoticonOutline,
    mdiFlagOutline,
    mdiFoodApple,
    mdiHeartOutline,
    mdiLeaf,
    mdiLightbulbOutline,
    mdiMagnify,
    mdiStarOutline,
  } from '@mdi/js';
  import { onMount } from 'svelte';
  import { t } from 'svelte-i18n';

  type Props = {
    value: string;
  };

  let { value = $bindable() }: Props = $props();

  const suggestedIcons: TopicIcon[] = [
    '📚 💡 🍳 🛠️ 🛒 📍 💻 🎬 📰 💬 ✈️ 💪 🎨 🎵 💰 🧠',
    '🏠 🛋️ 🌱 🐾 🚗 🏃 ⚽ 🎮 🎁 👕 💊 🎓 💼 📈 🔒 🤖',
    '📱 📷 📝 📅 🧾 🗺️ 🏔️ 🏖️ ☕ 🍞 🥗 🍷 👶 ❤️ ⚡ 🔬',
  ].flatMap((row) => row.split(' ').map((icon) => ({ icon, name: icon })));

  const tabs = $derived<Array<{ id: 'suggested' | TopicIconCategory; label: string; icon: string }>>([
    { id: 'suggested', label: $t('suggested_icons'), icon: mdiStarOutline },
    { id: 'objects', label: $t('icon_category_objects'), icon: mdiLightbulbOutline },
    { id: 'foods', label: $t('icon_category_food'), icon: mdiFoodApple },
    { id: 'activity', label: $t('icon_category_activities'), icon: mdiBasketball },
    { id: 'places', label: $t('icon_category_travel'), icon: mdiAirplane },
    { id: 'nature', label: $t('icon_category_nature'), icon: mdiLeaf },
    { id: 'people', label: $t('icon_category_people'), icon: mdiEmoticonOutline },
    { id: 'symbols', label: $t('icon_category_symbols'), icon: mdiHeartOutline },
    { id: 'flags', label: $t('icon_category_flags'), icon: mdiFlagOutline },
  ]);

  let library = $state.raw<TopicIconLibrary>();
  let category = $state<'suggested' | TopicIconCategory>('suggested');
  let query = $state('');
  let list = $state<HTMLElement>();

  const isSearching = $derived(!!query.trim());
  const icons = $derived(
    library && isSearching
      ? searchTopicIcons(library, query)
      : category === 'suggested'
        ? suggestedIcons
        : (library?.categories[category] ?? []),
  );

  const selectCategory = (id: typeof category) => {
    category = id;
    query = '';
    list?.scrollTo({ top: 0 });
  };

  const onkeydown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') {
      return;
    }
    event.preventDefault();
    if (isSearching && icons.length > 0) {
      value = icons[0].icon;
    }
  };

  onMount(async () => {
    try {
      library = await loadTopicIconLibrary();
    } catch (error) {
      handleError(error, $t('icons_load_failed'));
    }
  });
</script>

<div class="flex flex-col gap-2" data-testid="topic-icon-picker">
  <Input
    bind:value={query}
    type="search"
    leadingIcon={mdiMagnify}
    placeholder={$t('search_icons')}
    aria-label={$t('search_icons')}
    disabled={!library}
    oninput={() => list?.scrollTo({ top: 0 })}
    {onkeydown}
  />

  <div class="grid grid-cols-9" role="group" aria-label={$t('icon_categories')}>
    {#each tabs as tab (tab.id)}
      {const selected = $derived(!isSearching && category === tab.id)}
      <button
        type="button"
        class={[
          'flex h-9 items-center justify-center rounded-lg transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-40',
          selected ? 'bg-primary/10 text-primary' : 'text-light-600 enabled:hover:bg-light-200',
        ]}
        title={tab.label}
        aria-label={tab.label}
        aria-pressed={selected}
        disabled={tab.id !== 'suggested' && !library}
        onclick={() => selectCategory(tab.id)}
      >
        <Icon icon={tab.icon} size="20" aria-hidden />
      </button>
    {/each}
  </div>

  <div bind:this={list} class="h-75 overflow-y-auto overscroll-contain sm:h-55">
    {#if icons.length > 0}
      <div class="grid grid-cols-9 gap-y-1" role="group" aria-label={$t('icon')}>
        {#each icons as { icon, name } (icon)}
          <button
            type="button"
            class={[
              'mx-auto flex size-9 items-center justify-center rounded-lg text-xl transition-colors outline-none hover:bg-light-200 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset',
              value === icon && 'bg-primary/15 ring-1 ring-primary/40 ring-inset',
            ]}
            title={name === icon ? undefined : name}
            aria-label={name}
            aria-pressed={value === icon}
            onclick={() => (value = icon)}
          >
            {icon}
          </button>
        {/each}
      </div>
    {:else if isSearching}
      <p class="py-8 text-center text-sm text-light-600">{$t('icons_no_match')}</p>
    {/if}
  </div>
</div>
