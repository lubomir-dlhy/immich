<script lang="ts">
  import { ScreenshotKind } from '@immich/sdk';
  import { Icon } from '@immich/ui';
  import {
    mdiAccountCircleOutline,
    mdiChefHat,
    mdiCodeTags,
    mdiDotsHorizontal,
    mdiFileDocumentOutline,
    mdiFormatQuoteOpen,
    mdiMapMarkerOutline,
    mdiMessageTextOutline,
    mdiNewspaperVariantOutline,
    mdiPlayBoxOutline,
    mdiShoppingOutline,
    mdiWrenchOutline,
  } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import type { ClassValue } from 'svelte/elements';

  type Props = {
    kind: ScreenshotKind;
    variant?: 'overlay' | 'subtle';
    class?: ClassValue;
  };

  const { kind, variant = 'overlay', class: className }: Props = $props();

  const kinds = $derived<Record<ScreenshotKind, { icon: string; label: string }>>({
    [ScreenshotKind.SocialPost]: { icon: mdiAccountCircleOutline, label: $t('screenshot_kind_social_post') },
    [ScreenshotKind.Article]: { icon: mdiNewspaperVariantOutline, label: $t('screenshot_kind_article') },
    [ScreenshotKind.Chat]: { icon: mdiMessageTextOutline, label: $t('screenshot_kind_chat') },
    [ScreenshotKind.Code]: { icon: mdiCodeTags, label: $t('screenshot_kind_code') },
    [ScreenshotKind.Product]: { icon: mdiShoppingOutline, label: $t('screenshot_kind_product') },
    [ScreenshotKind.Place]: { icon: mdiMapMarkerOutline, label: $t('screenshot_kind_place') },
    [ScreenshotKind.Recipe]: { icon: mdiChefHat, label: $t('screenshot_kind_recipe') },
    [ScreenshotKind.Video]: { icon: mdiPlayBoxOutline, label: $t('screenshot_kind_video') },
    [ScreenshotKind.Document]: { icon: mdiFileDocumentOutline, label: $t('screenshot_kind_document') },
    [ScreenshotKind.Quote]: { icon: mdiFormatQuoteOpen, label: $t('screenshot_kind_quote') },
    [ScreenshotKind.Tool]: { icon: mdiWrenchOutline, label: $t('screenshot_kind_tool') },
    [ScreenshotKind.Other]: { icon: mdiDotsHorizontal, label: $t('screenshot_kind_other') },
  });

  const { icon, label } = $derived(kinds[kind] ?? kinds[ScreenshotKind.Other]);
</script>

<span
  class={[
    'inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium',
    variant === 'overlay' ? 'bg-black/55 text-white backdrop-blur-sm' : 'bg-light-100 text-light-700',
    className,
  ]}
>
  <Icon {icon} size="14" aria-hidden />
  {label}
</span>
