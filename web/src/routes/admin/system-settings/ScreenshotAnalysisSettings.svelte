<script lang="ts">
  import SettingInputField from '#lib/components/shared-components/settings/SettingInputField.svelte';
  import SettingSwitch from '#lib/components/shared-components/settings/SettingSwitch.svelte';
  import SystemConfigButtonRow from '#lib/components/shared-components/settings/SystemConfigButtonRow.svelte';
  import { SettingInputFieldType } from '#lib/constants.ts';
  import { createPreloadedQuery } from '#lib/queries/client.ts';
  import { getAdminConfigQuery } from '#lib/queries/config-admin.query.ts';
  import { Text } from '@immich/ui';
  import { cloneDeep } from 'lodash-es';
  import { t } from 'svelte-i18n';
  import { fade } from 'svelte/transition';

  const query = createPreloadedQuery(getAdminConfigQuery);
  const config = $derived(query.data);

  let configToEdit = $state(cloneDeep(config));
  const disabled = $derived(!configToEdit.screenshotAnalysis.enabled);
</script>

<div>
  <div in:fade={{ duration: 500 }}>
    <form autocomplete="off" onsubmit={(event) => event.preventDefault()}>
      <div class="ms-4 mt-4 flex flex-col gap-4">
        <Text size="small" color="muted">{$t('admin.screenshot_analysis_settings_intro')}</Text>

        <SettingSwitch
          title={$t('admin.screenshot_analysis_enabled')}
          subtitle={$t('admin.screenshot_analysis_enabled_description')}
          key="screenshotAnalysis.enabled"
          bind:checked={configToEdit.screenshotAnalysis.enabled}
        />

        <hr />

        <SettingInputField
          inputType={SettingInputFieldType.TEXT}
          label={$t('admin.screenshot_analysis_url')}
          description={$t('admin.screenshot_analysis_url_description')}
          key="screenshotAnalysis.url"
          bind:value={configToEdit.screenshotAnalysis.url}
          required={true}
          {disabled}
          isEdited={configToEdit.screenshotAnalysis.url !== config.screenshotAnalysis.url}
        />

        <SettingInputField
          inputType={SettingInputFieldType.PASSWORD}
          label={$t('api_key')}
          description={$t('admin.screenshot_analysis_api_key_description')}
          key="screenshotAnalysis.apiKey"
          bind:value={configToEdit.screenshotAnalysis.apiKey}
          {disabled}
          isEdited={configToEdit.screenshotAnalysis.apiKey !== config.screenshotAnalysis.apiKey}
        />

        <SettingInputField
          inputType={SettingInputFieldType.TEXT}
          label={$t('admin.screenshot_analysis_model')}
          description={$t('admin.screenshot_analysis_model_description')}
          key="screenshotAnalysis.model"
          bind:value={configToEdit.screenshotAnalysis.model}
          required={true}
          {disabled}
          isEdited={configToEdit.screenshotAnalysis.model !== config.screenshotAnalysis.model}
        />

        <SystemConfigButtonRow bind:configToEdit keys={['screenshotAnalysis']} />
      </div>
    </form>
  </div>
</div>
