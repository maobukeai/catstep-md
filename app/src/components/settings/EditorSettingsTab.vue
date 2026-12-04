<script setup lang="ts">
import { ref, computed } from 'vue';
import { openPathExternal, spellcheckDictsDir, spellcheckListDicts } from '../../lib/commands';
import { useSettingsStore, buildEditorFontStack } from '../../stores/settings';
import { useTabsStore } from '../../stores/tabs';
import { useToastsStore } from '../../stores/toasts';
import { useI18n } from '../../i18n';
import { useViewport } from '../../composables/useViewport';
import { isMacOS, isMobile } from '../../lib/platform';
import { shortcutLabel } from '../../lib/keybindings';
import { formatTauriChord } from '../../lib/shortcut-recorder';
import SettingSlider from './SettingSlider.vue';

const { t } = useI18n();
const settings = useSettingsStore();
const tabs = useTabsStore();
const toasts = useToastsStore();
const { isNarrow } = useViewport();
const macChord = isMacOS();
const isPhoneOrTablet = isMobile();

const livePreviewFontStack = computed(() => buildEditorFontStack(settings.fontFamily));
const livePreviewCodeFont = computed(() =>
  settings.codeFontFamily?.trim()
    ? `${settings.codeFontFamily.trim()}, "JetBrains Mono", Menlo, Consolas, monospace`
    : 'var(--font-mono, "JetBrains Mono", "SF Mono", Menlo, Consolas, monospace)'
);
const livePreviewHeadingFont = computed(() =>
  settings.headingFontSerif
    ? 'Georgia, "Noto Serif SC", "Source Han Serif SC", "Songti SC", serif'
    : livePreviewFontStack.value
);

interface PreviewSegment {
  type: 'text' | 'code' | 'mark';
  text: string;
}

function parseSampleInline(raw: string): PreviewSegment[] {
  const out: PreviewSegment[] = [];
  const re = /(`[^`]+`|==[^=]+==)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (m.index > last) out.push({ type: 'text', text: raw.slice(last, m.index) });
    const tok = m[0];
    if (tok.startsWith('`')) {
      out.push({ type: 'code', text: tok.slice(1, -1) });
    } else {
      out.push({ type: 'mark', text: tok.slice(2, -2) });
    }
    last = m.index + tok.length;
  }
  if (last < raw.length) out.push({ type: 'text', text: raw.slice(last) });
  return out;
}

const sampleBodySegments = computed(() => parseSampleInline(t('settingsPreview.sampleBody')));

function withChord(key: string, actionId: string): string {
  return t(key, { key: shortcutLabel(actionId, settings.keybindings, macChord) || '—' });
}

function onToggleOutlineGlobal() {
  settings.toggleOutline();
  tabs.setShowOutlineAll(settings.showOutline);
}

const previewMaxWidthSliderRef = ref<InstanceType<typeof SettingSlider>>();

const spellDicts = ref<string[]>(['en_US']);

async function refreshSpellDicts() {
  try {
    spellDicts.value = await spellcheckListDicts();
  } catch {
    spellDicts.value = ['en_US'];
  }
}

async function openDictsFolder() {
  try {
    const dir = await spellcheckDictsDir();
    // S20 — opener:allow-open-path is gone; the dictionaries folder lives
    // in the app config dir (an authorized root), so this passes the guard.
    await openPathExternal(dir);
    setTimeout(refreshSpellDicts, 1500);
  } catch (e) {
    toasts.error(`${e}`);
  }
}

void refreshSpellDicts();
</script>

<template>
  <div class="settings-tab-pane">
    <!-- Live Typography & Editor Behavior Micro-Preview Card -->
    <div class="settings-group">
      <div class="settings-group__card">
        <div class="live-typo-preview" data-testid="editor-live-typo-preview">
          <div class="live-typo-preview__bar">
            <span class="live-typo-preview__label">
              <span class="live-typo-preview__dot" aria-hidden="true"></span>
              {{ t('settingsPreview.liveCardTitle') }}
            </span>
            <div class="live-typo-preview__chips">
              <span class="live-typo-chip">{{ settings.fontSize }}px</span>
              <span class="live-typo-chip">LH {{ settings.lineHeight }}</span>
              <span class="live-typo-chip live-typo-chip--font">{{ settings.previewFitWidth ? '100%' : `${settings.previewMaxWidth}px` }}</span>
            </div>
          </div>
          <div
            class="live-typo-preview__stage"
            :style="{
              fontFamily: livePreviewFontStack,
              fontSize: `${settings.fontSize}px`,
              lineHeight: String(settings.lineHeight),
            }"
          >
            <div class="live-typo-line">
              <span v-if="settings.showLineNumbers" class="live-typo-gutter" aria-hidden="true">01</span>
              <div
                class="live-typo-heading"
                :style="{ fontFamily: livePreviewHeadingFont, marginBottom: `${Math.max(0.25, settings.paragraphSpacing * 0.45)}em` }"
              >
                {{ t('settingsPreview.sampleHeading') }}
              </div>
            </div>
            <div class="live-typo-line">
              <span v-if="settings.showLineNumbers" class="live-typo-gutter" aria-hidden="true">02</span>
              <p
                class="live-typo-body"
                :class="{ 'live-typo-body--nowrap': !settings.wordWrap }"
              >
                <template v-for="(seg, idx) in sampleBodySegments" :key="idx">
                  <code
                    v-if="seg.type === 'code'"
                    class="live-typo-code"
                    :style="{ fontFamily: livePreviewCodeFont }"
                  >{{ seg.text }}</code>
                  <mark v-else-if="seg.type === 'mark'" class="live-typo-highlight">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Group 1: Editor Habits -->
    <div class="settings-group">
      <div class="settings-group__title">{{ t('settings.groupEditorHabits') }}</div>
      <div class="settings-group__card">
        <!-- Row: Word wrap -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="wordWrap">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.wordWrap') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.wordWrapHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.wordWrap" @change="settings.toggleWordWrap()" />
          </div>
        </label>

        <!-- Row: Line numbers -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="lineNumbers">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.lineNumbers') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.lineNumbersHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.showLineNumbers" @change="settings.toggleLineNumbers()" />
          </div>
        </label>

        <!-- Row: Solid cursor -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.solidCursor') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.solidCursorHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.solidCursor" @change="settings.toggleSolidCursor()" />
          </div>
        </label>

        <!-- Row: Live preview -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="livePreview">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.livePreview') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.livePreviewHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.livePreview" @change="settings.toggleLivePreview()" />
          </div>
        </label>

        <!-- Row: Limit editor width (Desktop only) -->
        <label v-if="!isPhoneOrTablet && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.limitEditorWidth') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.limitEditorWidthHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.limitEditorWidth" @change="settings.toggleLimitEditorWidth()" />
          </div>
        </label>

        <!-- Row: Code block line numbers -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.codeBlockLineNumbers') }}</span>
            <p class="setting-row__hint">{{ t('settings.codeBlockLineNumbersHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.codeBlockLineNumbers"
              @change="settings.toggleCodeBlockLineNumbers()"
            />
          </div>
        </label>

        <!-- Row: Folding -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.folding') }}</span>
            <p class="setting-row__hint">{{ t('settings.foldingHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.foldingEnabled"
              @change="settings.toggleFolding()"
            />
          </div>
        </label>

        <!-- Row: Code block wrap -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.codeBlockWrap') }}</span>
            <p class="setting-row__hint">{{ t('settings.codeBlockWrapHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.codeBlockWrap"
              @change="settings.toggleCodeBlockWrap()"
            />
          </div>
        </label>

        <!-- Row: Vim mode (Desktop only) -->
        <label v-if="!isPhoneOrTablet && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.vimMode') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.vimModeHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.vimMode" @change="settings.toggleVimMode()" />
          </div>
        </label>

        <!-- Row: Slash commands -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.slashCommandsEnabled') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.slashCommandsHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.slashCommandsEnabled"
              @change="settings.toggleSlashCommandsEnabled()"
            />
          </div>
        </label>

        <!-- Row: Paste rich text as Markdown -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="pasteRichText">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.pasteRichTextAsMarkdown') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.pasteRichTextHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.pasteRichTextAsMarkdown"
              @change="settings.togglePasteRichTextAsMarkdown()"
            />
          </div>
        </label>
      </div>
    </div>

    <!-- Group 2: 页面排版与渲染 -->
    <div class="settings-group">
      <div class="settings-group__title">{{ t('settings.groupPreviewMarkdown') }}</div>
      <div class="settings-group__card">
        <!-- Row: Markdown hard breaks -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.markdownHardBreaks') }}</span>
            <p class="setting-row__hint">{{ t('settings.markdownHardBreaksHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.markdownHardBreaks"
              @change="settings.toggleMarkdownHardBreaks()"
            />
          </div>
        </label>

        <!-- Row: Smart quotes -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.smartQuotes') }}</span>
            <p class="setting-row__hint">{{ t('settings.smartQuotesHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.smartQuotes"
              @change="settings.toggleSmartQuotes()"
            />
          </div>
        </label>

        <!-- Row: Heading auto numbering -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.markdownAutoNumberHeadings') }}</span>
            <p class="setting-row__hint">{{ t('settings.markdownAutoNumberHeadingsHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.markdownAutoNumberHeadings"
              @change="settings.toggleMarkdownAutoNumberHeadings()"
            />
          </div>
        </label>

        <!-- Row: Preview fit width (Desktop only) -->
        <label v-if="!isPhoneOrTablet && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.previewFitWidth') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.previewFitWidthHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.previewFitWidth" @change="settings.togglePreviewFitWidth()" />
          </div>
        </label>

        <!-- Row: Preview max width (Desktop only) -->
        <div
          v-if="!isPhoneOrTablet && !isNarrow"
          class="setting-row"
          tabindex="0"
          @mouseenter="previewMaxWidthSliderRef?.activate()"
          @keydown.enter.prevent="previewMaxWidthSliderRef?.resetToDefault(); settings.setPreviewMaxWidth(760)"
        >
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.previewMaxWidth') }}</label>
            <p class="setting-row__hint">{{ t('settings.previewMaxWidthHint') }}</p>
          </div>
          <div class="setting-row__control">
            <div class="setting-slider-ctrl">
              <SettingSlider
                ref="previewMaxWidthSliderRef"
                :model-value="settings.previewMaxWidth"
                :min="480"
                :max="1600"
                :step="20"
                :default-value="760"
                unit="px"
                :disabled="settings.previewFitWidth"
                @update:model-value="settings.setPreviewMaxWidth"
              />
              <span
                class="setting-val-badge"
                :class="{ 'setting-val-badge--modified': settings.previewMaxWidth !== 760 }"
                :title="t('settingsPreview.sliderResetHint', { value: '760px' })"
                @click="previewMaxWidthSliderRef?.resetToDefault(); settings.setPreviewMaxWidth(760)"
              >
                {{ settings.previewMaxWidth }}px
              </span>
            </div>
          </div>
        </div>

        <!-- Row: PlantUML (Desktop only) -->
        <div v-if="!isPhoneOrTablet && !isNarrow" class="setting-row setting-row--stack-mobile">
          <div class="setting-row__info">
            <label class="setting-row__title-wrap">
              <span class="setting-row__title">{{ t('settings.plantuml') }}</span>
              <input
                type="checkbox"
                :checked="settings.plantumlEnabled"
                @change="settings.togglePlantuml()"
              />
            </label>
            <p class="setting-row__hint">{{ t('settings.plantumlHint') }}</p>
            <input
              v-if="settings.plantumlEnabled"
              type="text"
              :value="settings.plantumlServer"
              :placeholder="'https://www.plantuml.com/plantuml'"
              spellcheck="false"
              class="setting-text-input setting-text-input--mono"
              style="margin-top: 8px; width: 100%; max-width: 100%;"
              @change="settings.setPlantumlServer(($event.target as HTMLInputElement).value)"
            />
          </div>
        </div>

        <!-- Row: Reading default on mobile -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('reading.readingByDefaultOnMobile') }}</span>
            <p class="setting-row__hint">{{ t('reading.readingByDefaultOnMobileHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.readingByDefaultOnMobile"
              @change="settings.toggleReadingByDefaultOnMobile()"
            />
          </div>
        </label>
      </div>
    </div>

    <!-- Group 3: 大纲与侧边导航 -->
    <div class="settings-group">
      <div class="settings-group__title">{{ t('settings.groupOutlineSidebars') }}</div>
      <div class="settings-group__card">
        <!-- Row: Show outline (Desktop dock only) -->
        <label v-if="!isPhoneOrTablet && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.showOutline') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.showOutlineHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.showOutline" @change="onToggleOutlineGlobal()" />
          </div>
        </label>

        <!-- Row: Outline side (Desktop dock only) -->
        <div v-if="!isPhoneOrTablet && !isNarrow" class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.outlineSide') }}</label>
            <p class="setting-row__hint">{{ t('settingsPreview.outlineSideHint') }}</p>
          </div>
          <div class="setting-row__control">
            <select
              :value="settings.outlineSide"
              @change="settings.setOutlineSide(($event.target as HTMLSelectElement).value as 'left' | 'right')"
            >
              <option value="left">{{ t('settings.outlineSideLeft') }}</option>
              <option value="right">{{ t('settings.outlineSideRight') }}</option>
            </select>
          </div>
        </div>

        <!-- Row: Outline marker -->
        <div class="setting-row" data-setting-anchor="outline">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.outlineMarker') }}</label>
            <p class="setting-row__hint">{{ t('settingsPreview.outlineMarkerHint') }}</p>
          </div>
          <div class="setting-row__control">
            <select
              :value="settings.outlineMarker"
              @change="settings.setOutlineMarker(($event.target as HTMLSelectElement).value as 'jump' | 'number' | 'none')"
            >
              <option value="none">{{ t('settings.outlineMarkerNone') }}</option>
              <option value="number">{{ t('settings.outlineMarkerNumber') }}</option>
              <option v-if="!isPhoneOrTablet && !isNarrow" value="jump">{{ t('settings.outlineMarkerJump') }}</option>
            </select>
          </div>
        </div>

        <!-- Row: Explorer full names -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.explorerFullNames') }}</span>
            <p class="setting-row__hint">{{ t('settings.explorerFullNamesHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.explorerFullNames"
              @change="settings.toggleExplorerFullNames()"
            />
          </div>
        </label>

        <!-- Row: Show file tree (Desktop sidebar only) -->
        <label v-if="!isPhoneOrTablet && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.showFileTree') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.showFileTreeHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.showFileTree" @change="settings.toggleFileTree()" />
          </div>
        </label>

        <!-- Row: Show backlinks (Desktop sidebar only) -->
        <label v-if="!isPhoneOrTablet && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.showBacklinks') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.showBacklinksHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.showBacklinks" @change="settings.toggleBacklinks()" />
          </div>
        </label>

        <!-- Row: Show tags panel (Desktop sidebar only) -->
        <label v-if="!isPhoneOrTablet && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.showTagsPanel') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.showTagsPanelHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.showTagsPanel" @change="settings.toggleTagsPanel()" />
          </div>
        </label>
      </div>
    </div>

    <!-- Group 4: Writing Stats & Focus -->
    <div class="settings-group">
      <div class="settings-group__title">{{ t('settings.groupWritingStats') }}</div>
      <div class="settings-group__card">
        <!-- Row: Word count -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="stats">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('writingStats.showInStatusBar') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.showWritingStatsHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.showWritingStats"
              @change="settings.toggleWritingStats()"
            />
          </div>
        </label>

        <!-- Row: 工作区今日总字数 -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('writingStats.showWorkspaceDailyTotal') }}</span>
            <p class="setting-row__hint">{{ t('writingStats.frontMatterHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.showWorkspaceDailyTotal"
              @change="settings.toggleWorkspaceDailyTotal()"
              :disabled="!settings.showWritingStats"
            />
          </div>
        </label>

        <!-- Row: 专注模式 -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.focusMode') }}</span>
            <p class="setting-row__hint">{{ withChord('settings.focusModeHint', 'view.focusMode') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.focusMode" @change="settings.toggleFocusMode()" />
          </div>
        </label>

        <!-- Row: 显示状态栏番茄钟 -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('pomodoro.showControls') }}</span>
            <p class="setting-row__hint">{{ withChord('pomodoro.showControlsHint', 'pomodoro.startLast') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.pomodoroShowControls"
              @change="settings.togglePomodoroShowControls()"
            />
          </div>
        </label>

        <!-- Row: 启动时自动开启专注模式 -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('pomodoro.autoEngageFocus') }}</span>
            <p class="setting-row__hint">{{ t('pomodoro.autoEngageFocusHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.pomodoroAutoEngageFocus"
              @change="settings.togglePomodoroAutoEngageFocus()"
            />
          </div>
        </label>

        <!-- Row: Default focus duration -->
        <div class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('pomodoro.defaultDuration') }}</label>
            <p class="setting-row__hint">{{ t('settingsPreview.pomodoroDurationHint') }}</p>
          </div>
          <div class="setting-row__control">
            <div class="setting-pomodoro-ctrl">
              <select
                :value="[25, 50, 90].includes(settings.pomodoroDefaultMinutes) ? String(settings.pomodoroDefaultMinutes) : 'custom'"
                @change="(e) => {
                  const v = (e.target as HTMLSelectElement).value;
                  if (v !== 'custom') {
                    settings.setPomodoroDefaultMinutes(parseInt(v, 10));
                  }
                }"
              >
                <option value="25">25 {{ t('pomodoro.minShort') }}</option>
                <option value="50">50 {{ t('pomodoro.minShort') }}</option>
                <option value="90">90 {{ t('pomodoro.minShort') }}</option>
                <option value="custom">{{ t('settingsPreview.customOption') }}</option>
              </select>
              <input
                type="number"
                min="1"
                max="600"
                :value="settings.pomodoroDefaultMinutes"
                @input="settings.setPomodoroDefaultMinutes(parseInt(($event.target as HTMLInputElement).value, 10) || 25)"
                :aria-label="t('pomodoro.customDurationLabel')"
                class="setting-num-input"
              />
              <span class="setting-unit">{{ t('pomodoro.minShort') }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Group 5: Spellcheck & Dictionaries -->
    <div class="settings-group">
      <div class="settings-group__title">{{ t('settingsPreview.groupSpellcheck') }}</div>
      <div class="settings-group__card">
        <!-- Row: Offline Hunspell spellcheck -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="spellcheck">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.spellcheckEnabled') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.spellcheckEnabledHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.spellcheckEnabled" @change="settings.toggleSpellcheckEnabled()" />
          </div>
        </label>

        <!-- Row: Dictionary language -->
        <div v-if="settings.spellcheckEnabled || settings.spellCheck" class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.spellcheckLang') }}</label>
            <p class="setting-row__hint">{{ t('settings.spellcheckLangHint') }}</p>
          </div>
          <div class="setting-row__control">
            <div class="setting-actions-row">
              <select
                :value="settings.spellcheckLang"
                @change="settings.setSpellcheckLang(($event.target as HTMLSelectElement).value)"
              >
                <option v-for="code in spellDicts" :key="code" :value="code">{{ code }}</option>
              </select>
              <button v-if="!isPhoneOrTablet && !isNarrow" type="button" class="btn-setting" @click="openDictsFolder">
                {{ t('settings.spellcheckAddDict') }}
              </button>
            </div>
          </div>
        </div>

        <!-- Row: Native webview spellcheck -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.spellCheck') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.spellCheckNativeHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.spellCheck" @change="settings.toggleSpellCheck()" />
          </div>
        </label>
      </div>
    </div>

    <!-- Group 6: 资源与附件策略 -->
    <div class="settings-group">
      <div class="settings-group__title">{{ t('settings.groupAttachments') }}</div>
      <div class="settings-group__card">
        <!-- Row: 附件存储模式 -->
        <div class="setting-row" data-setting-anchor="attachments">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.attachmentMode') }}</label>
            <p class="setting-row__hint">{{ t('settings.attachmentModeHint') }}</p>
          </div>
          <div class="setting-row__control">
            <select
              :value="settings.attachmentMode"
              @change="settings.setAttachmentMode(($event.target as HTMLSelectElement).value as any)"
            >
              <option value="shared">{{ t('settings.attachmentModeShared') }}</option>
              <option value="per-file">{{ t('settings.attachmentModePerFile') }}</option>
              <option value="custom">{{ t('settings.attachmentModeCustom') }}</option>
            </select>
          </div>
        </div>

        <!-- Row: 共享目录名称 (仅 shared 模式) -->
        <div v-if="settings.attachmentMode === 'shared'" class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.assetsDirName') }}</label>
            <p class="setting-row__hint">{{ t('settings.assetsDirNameHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="text"
              :value="settings.assetsDirName"
              @change="settings.setAssetsDirName(($event.target as HTMLInputElement).value)"
              placeholder="_assets"
              class="setting-text-input"
            />
          </div>
        </div>

        <!-- Row: 自定义路径模板 (仅 custom 模式) -->
        <div v-if="settings.attachmentMode === 'custom'" class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.attachmentCustomPath') }}</label>
            <p class="setting-row__hint">{{ t('settings.attachmentCustomPathHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="text"
              :value="settings.attachmentCustomPath"
              @change="settings.setAttachmentCustomPath(($event.target as HTMLInputElement).value)"
              placeholder="./images/${filename}/"
              class="setting-text-input setting-text-input--mono"
            />
          </div>
        </div>

        <!-- Row: Image uploader -->
        <div class="setting-row" data-setting-anchor="imageUpload">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.imageUploaderSection') }}</label>
            <p class="setting-row__hint">{{ t('settingsPreview.imageUploaderHint') }}</p>
          </div>
          <div class="setting-row__control">
            <select
              :value="settings.imageUploader"
              @change="settings.setImageUpload({ imageUploader: ($event.target as HTMLSelectElement).value as any })"
            >
              <option value="none">{{ t('settings.imageUploaderNone') }}</option>
              <option v-if="!isPhoneOrTablet && !isNarrow" value="picgo">{{ t('settings.imageUploaderPicgo') }}</option>
              <option v-if="!isPhoneOrTablet && !isNarrow" value="command">{{ t('settings.imageUploaderCommand') }}</option>
              <option value="smms">{{ t('settings.imageUploaderSmms') }}</option>
              <option value="s3">{{ t('settings.imageUploaderS3') }}</option>
              <option value="github">{{ t('settings.imageUploaderGithub') }}</option>
            </select>
          </div>
        </div>

        <template v-if="settings.imageUploader !== 'none'">
          <!-- Row: 粘贴时自动上传 -->
          <label class="setting-row setting-row--clickable">
            <div class="setting-row__info">
              <span class="setting-row__title">{{ t('settings.imageUploadOnPaste') }}</span>
              <p class="setting-row__hint">{{ t('settings.imageUploadOnPasteHint') }}</p>
            </div>
            <div class="setting-row__control">
              <input
                type="checkbox"
                :checked="settings.imageUploadOnPaste"
                @change="settings.setImageUpload({ imageUploadOnPaste: ($event.target as HTMLInputElement).checked })"
              />
            </div>
          </label>

          <!-- Row: 保留本地副本 -->
          <label class="setting-row setting-row--clickable" data-setting-anchor="imageUploadKeepLocal">
            <div class="setting-row__info">
              <span class="setting-row__title">{{ t('settings.imageUploadKeepLocal') }}</span>
              <p class="setting-row__hint">{{ t('settings.imageUploadKeepLocalHint') }}</p>
            </div>
            <div class="setting-row__control">
              <input
                type="checkbox"
                :checked="settings.imageUploadKeepLocal"
                @change="settings.setImageUpload({ imageUploadKeepLocal: ($event.target as HTMLInputElement).checked })"
              />
            </div>
          </label>

          <!-- PicGo -->
          <div v-if="settings.imageUploader === 'picgo'" class="setting-row">
            <div class="setting-row__info">
              <label class="setting-row__title">{{ t('settings.picgoEndpoint') }}</label>
              <p class="setting-row__hint">{{ t('settings.picgoEndpointHint') }}</p>
            </div>
            <div class="setting-row__control">
              <input
                class="setting-text-input setting-text-input--mono"
                type="text"
                :value="settings.picgoEndpoint"
                @change="settings.setImageUpload({ picgoEndpoint: ($event.target as HTMLInputElement).value })"
                placeholder="http://127.0.0.1:36677/upload"
              />
            </div>
          </div>

          <!-- Custom Command -->
          <div v-if="settings.imageUploader === 'command'" class="setting-row">
            <div class="setting-row__info">
              <label class="setting-row__title">{{ t('settings.imageUploadCommand') }}</label>
              <p class="setting-row__hint">{{ t('settings.imageUploadCommandHint') }}</p>
            </div>
            <div class="setting-row__control">
              <input
                class="setting-text-input setting-text-input--mono"
                type="text"
                :value="settings.imageUploadCommand"
                @change="settings.setImageUpload({ imageUploadCommand: ($event.target as HTMLInputElement).value })"
                placeholder="picgo upload {path}"
              />
            </div>
          </div>

          <!-- SM.MS -->
          <div v-if="settings.imageUploader === 'smms'" class="setting-row">
            <div class="setting-row__info">
              <label class="setting-row__title">{{ t('settings.smmsToken') }}</label>
              <p class="setting-row__hint">{{ t('settings.smmsTokenHint') }}</p>
            </div>
            <div class="setting-row__control">
              <input
                class="setting-text-input setting-text-input--mono"
                type="password"
                :value="settings.smmsToken"
                @change="settings.setImageUpload({ smmsToken: ($event.target as HTMLInputElement).value })"
              />
            </div>
          </div>

          <!-- S3 -->
          <template v-if="settings.imageUploader === 's3'">
            <div class="setting-row">
              <div class="setting-row__info">
                <label class="setting-row__title">{{ t('settings.s3Endpoint') }}</label>
              </div>
              <div class="setting-row__control">
                <input class="setting-text-input setting-text-input--mono" type="text" :value="settings.s3Endpoint" @change="settings.setImageUpload({ s3Endpoint: ($event.target as HTMLInputElement).value })" placeholder="https://s3.amazonaws.com" />
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-row__info">
                <label class="setting-row__title">{{ t('settings.s3Region') }}</label>
              </div>
              <div class="setting-row__control">
                <input class="setting-text-input setting-text-input--mono" type="text" :value="settings.s3Region" @change="settings.setImageUpload({ s3Region: ($event.target as HTMLInputElement).value })" placeholder="us-east-1" />
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-row__info">
                <label class="setting-row__title">{{ t('settings.s3Bucket') }}</label>
              </div>
              <div class="setting-row__control">
                <input class="setting-text-input setting-text-input--mono" type="text" :value="settings.s3Bucket" @change="settings.setImageUpload({ s3Bucket: ($event.target as HTMLInputElement).value })" />
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-row__info">
                <label class="setting-row__title">{{ t('settings.s3AccessKeyId') }}</label>
              </div>
              <div class="setting-row__control">
                <input class="setting-text-input setting-text-input--mono" type="text" :value="settings.s3AccessKeyId" @change="settings.setImageUpload({ s3AccessKeyId: ($event.target as HTMLInputElement).value })" />
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-row__info">
                <label class="setting-row__title">{{ t('settings.s3SecretAccessKey') }}</label>
              </div>
              <div class="setting-row__control">
                <input class="setting-text-input setting-text-input--mono" type="password" :value="settings.s3SecretAccessKey" @change="settings.setImageUpload({ s3SecretAccessKey: ($event.target as HTMLInputElement).value })" />
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-row__info">
                <label class="setting-row__title">{{ t('settings.s3PathPrefix') }}</label>
              </div>
              <div class="setting-row__control">
                <input class="setting-text-input setting-text-input--mono" type="text" :value="settings.s3PathPrefix" @change="settings.setImageUpload({ s3PathPrefix: ($event.target as HTMLInputElement).value })" placeholder="images/" />
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-row__info">
                <label class="setting-row__title">{{ t('settings.s3CustomDomain') }}</label>
              </div>
              <div class="setting-row__control">
                <input class="setting-text-input setting-text-input--mono" type="text" :value="settings.s3CustomDomain" @change="settings.setImageUpload({ s3CustomDomain: ($event.target as HTMLInputElement).value })" placeholder="https://cdn.example.com" />
              </div>
            </div>
            <label class="setting-row setting-row--clickable">
              <div class="setting-row__info">
                <span class="setting-row__title">{{ t('settings.s3UsePathStyle') }}</span>
              </div>
              <div class="setting-row__control">
                <input type="checkbox" :checked="settings.s3UsePathStyle" @change="settings.setImageUpload({ s3UsePathStyle: ($event.target as HTMLInputElement).checked })" />
              </div>
            </label>
          </template>

          <!-- GitHub -->
          <template v-if="settings.imageUploader === 'github'">
            <div class="setting-row">
              <div class="setting-row__info">
                <label class="setting-row__title">{{ t('settings.ghImageRepo') }}</label>
              </div>
              <div class="setting-row__control">
                <input class="setting-text-input setting-text-input--mono" type="text" :value="settings.ghImageRepo" @change="settings.setImageUpload({ ghImageRepo: ($event.target as HTMLInputElement).value })" placeholder="owner/repo" />
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-row__info">
                <label class="setting-row__title">{{ t('settings.ghImageBranch') }}</label>
              </div>
              <div class="setting-row__control">
                <input class="setting-text-input setting-text-input--mono" type="text" :value="settings.ghImageBranch" @change="settings.setImageUpload({ ghImageBranch: ($event.target as HTMLInputElement).value })" placeholder="main" />
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-row__info">
                <label class="setting-row__title">{{ t('settings.ghImageToken') }}</label>
              </div>
              <div class="setting-row__control">
                <input class="setting-text-input setting-text-input--mono" type="password" :value="settings.ghImageToken" @change="settings.setImageUpload({ ghImageToken: ($event.target as HTMLInputElement).value })" />
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-row__info">
                <label class="setting-row__title">{{ t('settings.ghImagePathPrefix') }}</label>
              </div>
              <div class="setting-row__control">
                <input class="setting-text-input setting-text-input--mono" type="text" :value="settings.ghImagePathPrefix" @change="settings.setImageUpload({ ghImagePathPrefix: ($event.target as HTMLInputElement).value })" placeholder="images/" />
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-row__info">
                <label class="setting-row__title">{{ t('settings.ghImageCdn') }}</label>
              </div>
              <div class="setting-row__control">
                <select
                  :value="settings.ghImageCdn"
                  @change="settings.setImageUpload({ ghImageCdn: ($event.target as HTMLSelectElement).value as any })"
                >
                  <option value="jsdelivr">{{ t('settings.ghImageCdnJsdelivr') }}</option>
                  <option value="raw">{{ t('settings.ghImageCdnRaw') }}</option>
                </select>
              </div>
            </div>
          </template>
        </template>

        <!-- Row: 待整理箱开关 -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('inbox.workflowSetting') }}</span>
            <p class="setting-row__hint">{{ t('inbox.workflowSettingHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.inboxWorkflowEnabled" @change="settings.toggleInboxWorkflow()" />
          </div>
        </label>

        <!-- Row: 整理后自动前进 -->
        <label v-if="settings.inboxWorkflowEnabled" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('inbox.autoAdvanceSetting') }}</span>
            <p class="setting-row__hint">{{ t('inbox.autoAdvanceSettingHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.autoAdvanceInboxAfterOrganize" @change="settings.toggleAutoAdvanceInbox()" />
          </div>
        </label>

        <!-- Row: Global quick capture hotkey (Desktop only) -->
        <div v-if="!isPhoneOrTablet && settings.inboxWorkflowEnabled" class="setting-row">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settingsPreview.quickCaptureTitle') }}</span>
            <p class="setting-row__hint">{{ t('settingsPreview.quickCaptureHint') }}</p>
          </div>
          <div class="setting-row__control">
            <kbd v-if="settings.quickCaptureEnabled && settings.quickCaptureShortcut" class="kb-chip">
              {{ formatTauriChord(settings.quickCaptureShortcut, macChord) }}
            </kbd>
            <span v-else-if="!settings.quickCaptureEnabled" class="inbox-qc-disabled-text">
              {{ t('settingsPreview.statusDisabled') }}
            </span>
            <span v-else class="inbox-qc-disabled-text">
              {{ t('settingsPreview.statusUnbound') }}
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
@import './settings-common.css';

/* Live Typography Micro-Preview Card */
.live-typo-preview {
  position: relative;
  padding: 12px 14px 14px;
  background:
    radial-gradient(ellipse at top right, color-mix(in srgb, var(--accent) 9%, transparent) 0%, transparent 65%),
    color-mix(in srgb, var(--bg) 52%, var(--bg-elev));
  overflow: hidden;
}

.live-typo-preview::before {
  content: '';
  position: absolute;
  inset: 0 0 auto 0;
  height: 2px;
  background: linear-gradient(90deg, var(--accent), color-mix(in srgb, var(--accent) 35%, #f59e0b), transparent);
  opacity: 0.72;
}

.live-typo-preview__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.live-typo-preview__label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-muted);
}

.live-typo-preview__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent);
}

.live-typo-preview__chips {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.live-typo-chip {
  font-size: 10.5px;
  font-weight: 600;
  font-family: var(--font-mono, 'JetBrains Mono', monospace);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 11%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--accent) 22%, var(--border));
  border-radius: 999px;
  padding: 1px 7px;
  line-height: 1.45;
  white-space: nowrap;
}

.live-typo-chip--font {
  color: var(--text-muted);
  background: color-mix(in srgb, var(--bg-hover) 65%, var(--bg));
  border-color: color-mix(in srgb, var(--border) 75%, transparent);
}

.live-typo-preview__stage {
  background: var(--bg);
  border: 1px solid color-mix(in srgb, var(--border) 78%, transparent);
  border-radius: 10px;
  padding: 11px 14px;
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.03);
  transition: font-size 0.14s ease, line-height 0.14s ease;
  overflow-x: auto;
  max-width: 100%;
  box-sizing: border-box;
}

.live-typo-line {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.live-typo-gutter {
  flex-shrink: 0;
  width: 20px;
  text-align: right;
  font-size: 11px;
  line-height: 1.4;
  font-family: var(--font-mono, 'JetBrains Mono', monospace);
  color: var(--text-faint);
  user-select: none;
  opacity: 0.72;
}

.live-typo-heading {
  font-size: 1.18em;
  font-weight: 700;
  color: var(--text);
  letter-spacing: -0.01em;
  min-width: 0;
}

.live-typo-body {
  margin: 0;
  color: var(--text);
  min-width: 0;
  word-break: break-word;
}

.live-typo-body--nowrap {
  white-space: nowrap;
  word-break: normal;
}

.live-typo-code {
  font-size: 0.88em;
  padding: 1px 5px;
  margin: 0 2px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--accent) 10%, var(--bg-hover));
  border: 1px solid color-mix(in srgb, var(--accent) 18%, var(--border));
  color: var(--accent);
}

.live-typo-highlight {
  background: linear-gradient(180deg, transparent 15%, rgba(245, 158, 11, 0.28) 15%, rgba(245, 158, 11, 0.34) 92%, transparent 92%);
  color: var(--text);
  border-radius: 3px;
  padding: 0 3px;
}

.setting-row select,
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

.setting-row select:focus,
.setting-compact-select:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 16%, transparent);
}

/* Micro Toggle Switch (Export Tab Parity) */
.setting-row input[type='checkbox'],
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

.setting-row input[type='checkbox']::after,
.micro-toggle::after {
  content: '' !important;
  position: absolute !important;
  top: 3px !important;
  left: 3px !important;
  width: 12px !important;
  height: 12px !important;
  border-radius: 50% !important;
  background: #ffffff !important;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25) !important;
  transition: transform 0.2s cubic-bezier(0.4, 0, 0.2, 1) !important;
}

.setting-row input[type='checkbox']:checked,
.micro-toggle:checked {
  background: var(--accent) !important;
}

.setting-row input[type='checkbox']:checked::after,
.micro-toggle:checked::after {
  transform: translateX(14px) !important;
}

/* Slider ctrl & Badges */
.setting-slider-ctrl {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 200px;
}

.setting-val-badge {
  font-size: 11px;
  color: var(--text-muted);
  background: var(--bg-hover);
  padding: 2px 6px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}

.setting-val-badge--modified {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, var(--bg));
}

.btn-setting {
  height: 28px;
  padding: 3px 10px;
  font-size: 11.5px;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, var(--border) 90%, transparent);
  background: var(--bg);
  color: var(--text);
  cursor: pointer;
}

.btn-setting:hover {
  background: color-mix(in srgb, var(--accent) 8%, var(--bg));
  border-color: var(--accent);
  color: var(--accent);
}

.setting-pomodoro-ctrl {
  display: flex;
  align-items: center;
  gap: 6px;
}
.setting-pomodoro-ctrl select {
  width: 96px;
  height: 30px;
  font-size: 12px;
}
.setting-pomodoro-ctrl .setting-num-input {
  width: 56px;
  height: 30px;
  padding: 2px 6px;
  border: 1px solid color-mix(in srgb, var(--border) 90%, transparent);
  background: color-mix(in srgb, var(--bg-elev) 72%, var(--bg));
  color: var(--text);
  border-radius: 8px;
  font-size: 12px;
  box-sizing: border-box;
}
.setting-unit {
  font-size: 11px;
  color: var(--text-muted);
}
.setting-text-input {
  width: 100%;
  max-width: 240px;
  height: 30px;
  padding: 2px 10px;
  border: 1px solid color-mix(in srgb, var(--border) 90%, transparent);
  background: color-mix(in srgb, var(--bg-elev) 72%, var(--bg));
  color: var(--text);
  border-radius: 8px;
  font-size: 12px;
  box-sizing: border-box;
  outline: none;
}
.setting-text-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 16%, transparent);
}
.setting-text-input--mono {
  font-family: 'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace;
  font-size: 11.5px;
}
.kb-chip {
  display: inline-flex;
  align-items: center;
  padding: 3px 8px;
  font-size: 11px;
  font-family: 'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace;
  background: var(--bg);
  border: 1px solid color-mix(in srgb, var(--border) 88%, transparent);
  border-radius: 6px;
  color: var(--text);
}
.inbox-qc-disabled-text {
  font-size: 11px;
  color: var(--text-faint);
}
</style>

<style>
:root.narrow-viewport .setting-pomodoro-ctrl {
  width: 100%;
  flex-wrap: wrap;
}

:root.narrow-viewport .setting-pomodoro-ctrl select {
  flex: 1;
  min-width: 110px;
  min-height: 36px;
}

:root.narrow-viewport .setting-pomodoro-ctrl .setting-num-input {
  min-height: 36px;
  width: 68px;
}

:root.narrow-viewport .setting-text-input {
  max-width: 100%;
  min-height: 36px;
}
</style>
