import { featureFlagsManager } from '#lib/managers/feature-flags-manager.svelte.ts';
import ScreenshotTopicEditModal from '#lib/modals/ScreenshotTopicEditModal.svelte';
import ScreenshotTopicMergeModal from '#lib/modals/ScreenshotTopicMergeModal.svelte';
import ScreenshotTopicsModal from '#lib/modals/ScreenshotTopicsModal.svelte';
import { executeMutation } from '#lib/queries/client.ts';
import {
  analyzeScreenshotMutation,
  analyzeScreenshotTopicMutation,
  deleteScreenshotTopicMutation,
  removeScreenshotMutation,
  restoreTrashedScreenshotMutation,
  setScreenshotStateMutation,
  setScreenshotTopicsMutation,
  trashScreenshotMutation,
} from '#lib/queries/screenshot.query.ts';
import { getDropResult } from '#lib/utils/screenshot-graph.ts';
import {
  AssetTypeEnum,
  ScreenshotState,
  type AssetResponseDto,
  type ScreenshotResponseDto,
  type ScreenshotTopicResponseDto,
} from '@immich/sdk';
import { modalManager, toastManager, type ActionItem } from '@immich/ui';
import {
  mdiArchiveArrowDownOutline,
  mdiBookmarkOutline,
  mdiCallMerge,
  mdiCellphoneScreenshot,
  mdiCheck,
  mdiDeleteOutline,
  mdiEmoticonOutline,
  mdiFileTreeOutline,
  mdiFolderMoveOutline,
  mdiImageRemoveOutline,
  mdiInboxArrowDownOutline,
  mdiPencilOutline,
  mdiPlus,
  mdiRefresh,
  mdiShapeOutline,
  mdiSortVariant,
  mdiTrashCanOutline,
} from '@mdi/js';
import type { MessageFormatter } from 'svelte-i18n';

const undoTimeout = 6000;
const latestStateChange = new Map<string, number>();
let stateChangeCounter = 0;

const getStateMessage = ($t: MessageFormatter, state: ScreenshotState) => {
  const messages: Record<ScreenshotState, string> = {
    [ScreenshotState.Inbox]: $t('screenshot_moved_to_inbox'),
    [ScreenshotState.Later]: $t('screenshot_saved_for_later'),
    [ScreenshotState.Done]: $t('screenshot_marked_done'),
    [ScreenshotState.Archived]: $t('screenshot_archived'),
  };
  return messages[state];
};

export const changeScreenshotState = async (
  $t: MessageFormatter,
  screenshot: ScreenshotResponseDto,
  state: ScreenshotState,
  { undoable = true }: { undoable?: boolean } = {},
) => {
  if (screenshot.state === state) {
    return;
  }

  const previousState = screenshot.state;
  const change = ++stateChangeCounter;
  latestStateChange.set(screenshot.assetId, change);
  await executeMutation(setScreenshotStateMutation, [{ screenshot, state }], {
    onSuccess: () => {
      if (!undoable) {
        return;
      }

      toastManager.primary(
        {
          description: getStateMessage($t, state),
          button: (close) => ({
            label: $t('undo'),
            onclick: () => {
              close();
              if (latestStateChange.get(screenshot.assetId) !== change) {
                return;
              }
              void changeScreenshotState($t, { ...screenshot, state }, previousState, { undoable: false });
            },
          }),
        },
        { timeout: undoTimeout },
      );
    },
  });
};

export const dropScreenshotOnTopic = (
  $t: MessageFormatter,
  screenshot: ScreenshotResponseDto,
  topic: { id: string; name: string },
) => {
  const result = getDropResult(screenshot, topic.id);
  if (!result) {
    return;
  }

  const { assetId } = screenshot;
  const previousTopicIds = screenshot.topics.map(({ id }) => id);
  return executeMutation(setScreenshotTopicsMutation, [{ assetId, topicIds: result.topicIds }], {
    onSuccess: () => {
      toastManager.primary(
        {
          description: result.isMove
            ? $t('screenshot_moved_to_topic', { values: { topic: topic.name } })
            : $t('screenshot_added_to_topic', { values: { topic: topic.name } }),
          button: (close) => ({
            label: $t('undo'),
            onclick: () => {
              close();
              void executeMutation(setScreenshotTopicsMutation, [{ assetId, topicIds: previousTopicIds }]);
            },
          }),
        },
        { timeout: undoTimeout },
      );
    },
  });
};

const trashScreenshot = ($t: MessageFormatter, assetId: string) =>
  executeMutation(trashScreenshotMutation, [{ assetBulkDeleteDto: { ids: [assetId] } }], {
    onSuccess: () => {
      toastManager.primary(
        {
          description: $t('assets_trashed_count', { values: { count: 1 } }),
          button: (close) => ({
            label: $t('undo'),
            onclick: () => {
              close();
              void executeMutation(restoreTrashedScreenshotMutation, [{ bulkIdsDto: { ids: [assetId] } }]);
            },
          }),
        },
        { timeout: undoTimeout },
      );
    },
  });

export const getScreenshotActions = ($t: MessageFormatter, screenshot: ScreenshotResponseDto) => {
  const StudyLater: ActionItem = {
    title: $t('study_later'),
    icon: mdiBookmarkOutline,
    $if: () => screenshot.state !== ScreenshotState.Later,
    onAction: () => changeScreenshotState($t, screenshot, ScreenshotState.Later),
  };

  const MoveToInbox: ActionItem = {
    title: $t('move_to_inbox'),
    icon: mdiInboxArrowDownOutline,
    $if: () => screenshot.state !== ScreenshotState.Inbox,
    onAction: () => changeScreenshotState($t, screenshot, ScreenshotState.Inbox),
  };

  const Done: ActionItem = {
    title: $t('mark_as_done'),
    icon: mdiCheck,
    $if: () => screenshot.state !== ScreenshotState.Done,
    onAction: () => changeScreenshotState($t, screenshot, ScreenshotState.Done),
  };

  const Archive: ActionItem = {
    title: $t('archive'),
    icon: mdiArchiveArrowDownOutline,
    $if: () => screenshot.state !== ScreenshotState.Archived,
    onAction: () => changeScreenshotState($t, screenshot, ScreenshotState.Archived),
  };

  const Reanalyse: ActionItem = {
    title: $t('reanalyse_screenshot'),
    icon: mdiRefresh,
    onAction: () => executeMutation(analyzeScreenshotMutation, [{ assetId: screenshot.assetId }]),
  };

  const ChangeTopics: ActionItem = {
    title: $t('change_screenshot_topics'),
    icon: mdiShapeOutline,
    onAction: () => modalManager.show(ScreenshotTopicsModal, { screenshot }),
  };

  const RemoveFromScreenshots: ActionItem = {
    title: $t('remove_from_screenshots'),
    icon: mdiImageRemoveOutline,
    onAction: () => executeMutation(removeScreenshotMutation, [{ assetId: screenshot.assetId }]),
  };

  const MoveToTrash: ActionItem = {
    title: $t('to_trash'),
    icon: mdiDeleteOutline,
    color: 'danger',
    $if: () => featureFlagsManager.value.trash,
    onAction: () => trashScreenshot($t, screenshot.assetId),
  };

  return { StudyLater, MoveToInbox, Done, Archive, Reanalyse, ChangeTopics, RemoveFromScreenshots, MoveToTrash };
};

export const getScreenshotTopicActions = (
  $t: MessageFormatter,
  topic: ScreenshotTopicResponseDto,
  topics: ScreenshotTopicResponseDto[],
  { onDelete }: { onDelete?: () => void } = {},
) => {
  const Rename: ActionItem = {
    title: $t('rename'),
    icon: mdiPencilOutline,
    onAction: () => modalManager.show(ScreenshotTopicEditModal, { topic }),
  };

  const ChangeIcon: ActionItem = {
    title: $t('change_icon'),
    icon: mdiEmoticonOutline,
    onAction: () => modalManager.show(ScreenshotTopicEditModal, { topic }),
  };

  const AddSubtopic: ActionItem = {
    title: $t('new_screenshot_subtopic'),
    icon: mdiFileTreeOutline,
    $if: () => !topic.parentId,
    onAction: () => modalManager.show(ScreenshotTopicEditModal, { parentId: topic.id }),
  };

  const Move: ActionItem = {
    title: $t('move_to'),
    icon: mdiFolderMoveOutline,
    onAction: () => modalManager.show(ScreenshotTopicEditModal, { topic }),
  };

  const SortIntoSubtopics: ActionItem = {
    title: $t('sort_into_subtopics'),
    icon: mdiSortVariant,
    $if: () => !topic.parentId && topic.count > 0,
    onAction: () =>
      executeMutation(analyzeScreenshotTopicMutation, [{ id: topic.id }], {
        confirm: {
          title: $t('sort_into_subtopics'),
          prompt: $t('sort_into_subtopics_prompt', { values: { name: topic.name, count: topic.count } }),
          confirmText: $t('sort_into_subtopics_confirm'),
        },
      }),
  };

  const Merge: ActionItem = {
    title: $t('merge_into'),
    icon: mdiCallMerge,
    $if: () => topics.length > 1,
    onAction: () =>
      modalManager.show(ScreenshotTopicMergeModal, {
        source: topic,
        candidates: topics.filter(({ id }) => id !== topic.id),
      }),
  };

  const Delete: ActionItem = {
    title: $t('delete'),
    icon: mdiTrashCanOutline,
    color: 'danger',
    onAction: () =>
      executeMutation(deleteScreenshotTopicMutation, [{ id: topic.id }], {
        confirm: {
          title: $t('delete_screenshot_topic'),
          prompt: topics.some(({ parentId }) => parentId === topic.id)
            ? $t('delete_screenshot_topic_with_subtopics_prompt', { values: { name: topic.name } })
            : $t('delete_screenshot_topic_prompt', { values: { name: topic.name } }),
          confirmText: $t('delete'),
        },
        onSuccess: () => onDelete?.(),
      }),
  };

  return { Rename, ChangeIcon, AddSubtopic, Move, SortIntoSubtopics, Merge, Delete };
};

export const getScreenshotTopicListActions = ($t: MessageFormatter) => {
  const CreateTopic: ActionItem = {
    title: $t('new_screenshot_topic'),
    icon: mdiPlus,
    onAction: () => modalManager.show(ScreenshotTopicEditModal, {}),
  };

  return { CreateTopic };
};

export const getScreenshotAssetActions = (
  $t: MessageFormatter,
  asset: AssetResponseDto,
  { enabled, isOwner, screenshot }: { enabled: boolean; isOwner: boolean; screenshot?: ScreenshotResponseDto | null },
) => {
  const AnalyseAsScreenshot: ActionItem = {
    title: screenshot ? $t('reanalyse_screenshot') : $t('analyse_as_screenshot'),
    icon: mdiCellphoneScreenshot,
    $if: () => enabled && isOwner && asset.type === AssetTypeEnum.Image && screenshot !== undefined,
    onAction: () => executeMutation(analyzeScreenshotMutation, [{ assetId: asset.id }]),
  };

  return { AnalyseAsScreenshot };
};
