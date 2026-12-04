<script setup lang="ts">
import { computed, ref } from 'vue';
import { setAsDefaultMarkdownEditor } from '../../lib/commands';
import { useSettingsStore } from '../../stores/settings';
import { useToastsStore } from '../../stores/toasts';
import { useI18n } from '../../i18n';
import { isMobile } from '../../lib/platform';
import { useViewport } from '../../composables/useViewport';

const { t } = useI18n();
const settings = useSettingsStore();
const toasts = useToastsStore();
const { isNarrow } = useViewport();

const isMobilePlatform = isMobile();
const isZh = computed(() => (settings.language || 'zh').startsWith('zh'));

const settingDefault = ref(false);
async function setAsDefault() {
  settingDefault.value = true;
  try {
    const msg = await setAsDefaultMarkdownEditor({
      lang: isZh.value ? 'zh' : 'en',
    });
    toasts.success(msg);
  } catch (e) {
    toasts.error(String(e));
  } finally {
    settingDefault.value = false;
  }
}

const defaultBtnText = computed(() => {
  if (settingDefault.value) {
    return t('settings.settingDefault');
  }
  const raw = t('settings.setDefault');
  return raw.replace(/^[^\w\u4e00-\u9fa5]+/, '').trim() || raw;
});
</script>

<template>
  <div class="settings-tab-pane">
    <!-- Group 1: Daily Notes & Journal -->
    <div class="settings-group">
      <div class="settings-group__title">
        {{ t('settingsPreview.groupDailyNotes') }}
      </div>
      <div class="settings-group__card">
        <!-- Daily Notes Folder -->
        <div class="setting-row" data-setting-anchor="dailyNotes">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.dailyNotesFolder') }}</label>
            <span class="setting-row__desc">
              {{ t('settingsPreview.dailyNotesFolderHint') }}
            </span>
          </div>
          <div class="setting-row__control">
            <input
              type="text"
              class="setting-compact-input"
              :value="settings.dailyNotesFolder"
              @change="settings.setDailyNotesFolder(($event.target as HTMLInputElement).value)"
              placeholder="Daily"
            />
          </div>
        </div>

        <!-- Daily Notes Filename Format -->
        <div class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.dailyNotesFormat') }}</label>
            <span class="setting-row__desc">
              {{ t('settingsPreview.dailyNotesFormatHint') }}
            </span>
          </div>
          <div class="setting-row__control">
            <input
              type="text"
              class="setting-compact-input"
              :value="settings.dailyNotesFormat"
              @change="settings.setDailyNotesFormat(($event.target as HTMLInputElement).value)"
              placeholder="YYYY-MM-DD.md"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- Group 2: Startup & Session -->
    <div class="settings-group">
      <div class="settings-group__title">
        {{ t('settingsPreview.groupStartupSession') }}
      </div>
      <div class="settings-group__card">
        <!-- Restore Session -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="restoreSession">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.restoreSession') }}</span>
            <span class="setting-row__desc">{{ t('settings.restoreSessionHint') }}</span>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              class="micro-toggle"
              :checked="settings.restoreSession"
              @change="settings.toggleRestoreSession()"
            />
          </div>
        </label>

        <!-- Startup View Mode -->
        <div class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.startupViewMode') }}</label>
            <span class="setting-row__desc">{{ t('settings.startupViewModeHint') }}</span>
          </div>
          <div class="setting-row__control">
            <select
              class="setting-compact-select"
              :value="settings.startupViewMode ?? ''"
              @change="settings.setStartupViewMode((($event.target as HTMLSelectElement).value || null) as any)"
            >
              <option value="">{{ t('settings.startupViewModeLastUsed') }}</option>
              <option value="edit">{{ t('settingsPreview.viewModeEdit') }}</option>
              <option value="liveEdit">{{ t('settingsPreview.viewModeLiveEdit') }}</option>
              <option v-if="!isNarrow" value="split">{{ t('settingsPreview.viewModeSplit') }}</option>
              <option value="preview">{{ t('settingsPreview.viewModePreview') }}</option>
              <option value="reading">{{ t('settingsPreview.viewModeReading') }}</option>
            </select>
          </div>
        </div>

        <!-- Per-workspace Tabs -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.perWorkspaceTabs') }}</span>
            <span class="setting-row__desc">{{ t('settings.perWorkspaceTabsHint') }}</span>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              class="micro-toggle"
              :checked="settings.perWorkspaceTabs"
              @change="settings.togglePerWorkspaceTabs()"
            />
          </div>
        </label>

        <!-- Open file in new window (Desktop only) -->
        <label v-if="!isMobilePlatform && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.openFileInNewWindow') }}</span>
            <span class="setting-row__desc">{{ t('settings.openFileInNewWindowHint') }}</span>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              class="micro-toggle"
              :checked="settings.openFileInNewWindow"
              @change="settings.toggleOpenFileInNewWindow()"
            />
          </div>
        </label>
      </div>
    </div>

    <!-- Group 3: File Behavior & Automation -->
    <div class="settings-group">
      <div class="settings-group__title">
        {{ t('settingsPreview.groupFileBehavior') }}
      </div>
      <div class="settings-group__card">
        <!-- 自动刷新被外部修改的文件 -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="fileBehavior">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.autoReloadExternalChanges') }}</span>
            <span class="setting-row__desc">{{ t('settings.autoReloadExternalChangesHint') }}</span>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              class="micro-toggle"
              :checked="settings.autoReloadExternalChanges"
              @change="settings.toggleAutoReloadExternalChanges()"
            />
          </div>
        </label>

        <!-- 窗口失去焦点时自动保存 -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.autoSaveOnBlur') }}</span>
            <span class="setting-row__desc">{{ t('settings.autoSaveOnBlurHint') }}</span>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              class="micro-toggle"
              :checked="settings.autoSaveOnBlur"
              @change="settings.toggleAutoSaveOnBlur()"
            />
          </div>
        </label>

        <!-- 打开文件后自动切到所在文件夹 -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.revealInFileTreeOnOpen') }}</span>
            <span class="setting-row__desc">{{ t('settings.revealInFileTreeOnOpenHint') }}</span>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              class="micro-toggle"
              :checked="settings.revealInFileTreeOnOpen"
              @change="settings.toggleRevealInFileTreeOnOpen()"
            />
          </div>
        </label>

        <!-- 用系统默认程序打开链接的文件 (Desktop only) -->
        <label v-if="!isMobilePlatform && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.openLinkedFilesExternally') }}</span>
            <span class="setting-row__desc">{{ t('settings.openLinkedFilesExternallyHint') }}</span>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              class="micro-toggle"
              :checked="settings.openLinkedFilesExternally"
              @change="settings.toggleOpenLinkedFilesExternally()"
            />
          </div>
        </label>
      </div>
    </div>

    <!-- Group 4: System & File Association (Desktop only) -->
    <div v-if="!isMobilePlatform && !isNarrow" class="settings-group">
      <div class="settings-group__title">
        {{ t('settingsPreview.groupSystemFileAssoc') }}
      </div>
      <div class="settings-group__card">
        <div class="setting-row" data-setting-anchor="fileAssoc">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.fileAssoc') }}</label>
            <span class="setting-row__desc">{{ t('settings.setDefaultHint') }}</span>
          </div>
          <div class="setting-row__control">
            <button
              type="button"
              class="btn-setting-action"
              :disabled="settingDefault"
              @click="setAsDefault"
            >
              {{ defaultBtnText }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
@import './settings-common.css';

.setting-compact-input {
  width: 184px;
  height: 30px;
  padding: 2px 10px;
  border: 1px solid color-mix(in srgb, var(--border) 90%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--bg-elev) 72%, var(--bg));
  color: var(--text);
  font-size: 12px;
  font-family: inherit;
  box-sizing: border-box;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.setting-compact-input:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 16%, transparent);
}

.setting-compact-select {
  width: 148px;
  height: 30px;
  padding: 2px 28px 2px 10px;
  border: 1px solid color-mix(in srgb, var(--border) 92%, transparent);
  border-radius: 8px;
  background-color: color-mix(in srgb, var(--bg-elev) 72%, var(--bg));
  color: var(--text);
  font-size: 12px;
  font-family: inherit;
  box-sizing: border-box;
  cursor: pointer;
  outline: none;
}

.setting-compact-select:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 16%, transparent);
}

/* Micro Toggle Switch */
.micro-toggle {
  appearance: none;
  -webkit-appearance: none;
  width: 32px !important;
  height: 18px !important;
  border-radius: 18px !important;
  background: color-mix(in srgb, var(--text-faint) 45%, transparent) !important;
  cursor: pointer;
  position: relative;
  outline: none;
  border: none;
  flex-shrink: 0;
  margin: 0;
  transition: background-color 0.2s cubic-bezier(0.4, 0, 0.2, 1);
}

.micro-toggle::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 12px !important;
  height: 12px !important;
  border-radius: 50% !important;
  background: #ffffff !important;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25) !important;
  transition: transform 0.2s cubic-bezier(0.4, 0, 0.2, 1) !important;
}

.micro-toggle:checked {
  background: var(--accent) !important;
}

.micro-toggle:checked::after {
  transform: translateX(14px) !important;
}

/* Text Action Button */
.btn-setting-action {
  background: color-mix(in srgb, var(--accent) 8%, var(--bg));
  color: var(--text);
  border: 1px solid color-mix(in srgb, var(--accent) 26%, var(--border));
  padding: 5px 12px;
  font-size: 11.5px;
  font-weight: 500;
  border-radius: 8px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1.3;
  transition: all 0.15s ease;
  white-space: nowrap;
}

.btn-setting-action:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 13%, var(--bg));
}

.btn-setting-action:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>

<style>
:root.narrow-viewport .setting-compact-input,
:root.narrow-viewport .setting-compact-select {
  width: 100%;
  max-width: 100%;
  min-height: 36px;
}
</style>
