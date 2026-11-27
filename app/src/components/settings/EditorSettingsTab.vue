<script setup lang="ts">
import { ref, computed } from 'vue';
import { openPathExternal, spellcheckDictsDir, spellcheckListDicts } from '../../lib/commands';
import { useSettingsStore } from '../../stores/settings';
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
const isZh = computed(() => (settings.language || 'zh').startsWith('zh'));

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
    <!-- Group 1: 编辑器习惯 -->
    <div class="settings-group">
      <div class="settings-group__title">{{ t('settings.groupEditorHabits') }}</div>
      <div class="settings-group__card">
        <!-- Row: Word wrap -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="wordWrap">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.wordWrap') }}</span>
            <p class="setting-row__hint">{{ isZh ? '文本自动折行显示，防止水平滚动条' : 'Wrap long lines to fit editor width' }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.wordWrap" @change="settings.toggleWordWrap()" />
          </div>
        </label>

        <!-- Row: Line numbers -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="lineNumbers">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.lineNumbers') }}</span>
            <p class="setting-row__hint">{{ isZh ? '在编辑器左侧显示行号栏' : 'Show line numbers on the left margin' }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.showLineNumbers" @change="settings.toggleLineNumbers()" />
          </div>
        </label>

        <!-- Row: Solid cursor -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.solidCursor') }}</span>
            <p class="setting-row__hint">{{ isZh ? '光标常亮静止不闪烁，减少视觉干扰' : 'Non-blinking steady cursor' }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.solidCursor" @change="settings.toggleSolidCursor()" />
          </div>
        </label>

        <!-- Row: Live preview -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="livePreview">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.livePreview') }}</span>
            <p class="setting-row__hint">{{ isZh ? 'Typora 风格实时就地渲染，光标所在处展开语法' : 'Typora-style inline live preview' }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.livePreview" @change="settings.toggleLivePreview()" />
          </div>
        </label>

        <!-- Row: Limit editor width (Desktop only) -->
        <label v-if="!isPhoneOrTablet && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.limitEditorWidth') || '居中限制编辑器最大宽度' }}</span>
            <p class="setting-row__hint">{{ isZh ? '宽屏显示器下保持舒适的人体工程学阅读行长' : 'Keep comfortable reading line length on wide screens' }}</p>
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

        <!-- Row: Vim 模式 (桌面端专享) -->
        <label v-if="!isPhoneOrTablet && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.vimMode') }}</span>
            <p class="setting-row__hint">{{ isZh ? '启用 CodeMirror 原生 Vim 键盘编辑模式与快捷键' : 'Enable Vim keybindings for CodeMirror editor' }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.vimMode" @change="settings.toggleVimMode()" />
          </div>
        </label>

        <!-- Row: 斜杠命令 -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.slashCommandsEnabled') }}</span>
            <p class="setting-row__hint">{{ isZh ? '在新行开头输入 / 快速唤出格式与组件插入菜单' : 'Type / at the start of a line to insert blocks' }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.slashCommandsEnabled"
              @change="settings.toggleSlashCommandsEnabled()"
            />
          </div>
        </label>

        <!-- Row: 富文本粘贴转 Markdown -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="pasteRichText">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.pasteRichTextAsMarkdown') }}</span>
            <p class="setting-row__hint">{{ isZh ? '从网页、飞书、Notion、Word 等复制时，将剪贴板富文本（加粗、链接、列表、表格等）转换为 Markdown' : 'Convert clipboard rich text (bold, links, lists, tables…) to Markdown when pasting from browsers, Feishu, Notion, Word, etc.' }}</p>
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
            <p class="setting-row__hint">{{ isZh ? '预览区域铺满窗口，忽略最大宽度限制' : 'Fit preview area to window width' }}</p>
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
                :title="isZh ? '点击或聚焦滑块按 Enter 恢复默认 (760px)' : 'Click or press Enter on slider to reset (760px)'"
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
            <p class="setting-row__hint">{{ isZh ? '在编辑区侧边默认浮现目录大纲导航' : 'Show outline panel by default' }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.showOutline" @change="onToggleOutlineGlobal()" />
          </div>
        </label>

        <!-- Row: Outline side (Desktop dock only) -->
        <div v-if="!isPhoneOrTablet && !isNarrow" class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.outlineSide') }}</label>
            <p class="setting-row__hint">{{ isZh ? '控制大纲停靠在编辑区左侧或右侧' : 'Position outline on left or right' }}</p>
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
            <p class="setting-row__hint">{{ isZh ? '大纲各级标题前的前缀标识风格' : 'Prefix style for heading items in outline' }}</p>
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
            <p class="setting-row__hint">{{ isZh ? '侧边栏显示文件目录树导航' : 'Show file explorer in sidebar' }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.showFileTree" @change="settings.toggleFileTree()" />
          </div>
        </label>

        <!-- Row: Show backlinks (Desktop sidebar only) -->
        <label v-if="!isPhoneOrTablet && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.showBacklinks') }}</span>
            <p class="setting-row__hint">{{ isZh ? '侧边栏显示当前笔记的双向反向链接' : 'Show bidirectional backlinks in sidebar' }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.showBacklinks" @change="settings.toggleBacklinks()" />
          </div>
        </label>

        <!-- Row: Show tags panel (Desktop sidebar only) -->
        <label v-if="!isPhoneOrTablet && !isNarrow" class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.showTagsPanel') }}</span>
            <p class="setting-row__hint">{{ isZh ? '侧边栏显示工作区全部标签面板' : 'Show workspace tags explorer in sidebar' }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.showTagsPanel" @change="settings.toggleTagsPanel()" />
          </div>
        </label>
      </div>
    </div>

    <!-- Group 4: 写作统计与专注 -->
    <div class="settings-group">
      <div class="settings-group__title">{{ t('settings.groupWritingStats') }}</div>
      <div class="settings-group__card">
        <!-- Row: 字数统计 -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="stats">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('writingStats.showInStatusBar') }}</span>
            <p class="setting-row__hint">{{ isZh ? '在底部状态栏实时显示当前文章字数与预计阅读时长' : 'Display word count and reading time in status bar' }}</p>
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

        <!-- Row: 默认专注时长 -->
        <div class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('pomodoro.defaultDuration') }}</label>
            <p class="setting-row__hint">{{ isZh ? '每次开启番茄钟时的倒计时分钟数' : 'Default countdown duration for new sessions' }}</p>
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
                <option value="custom">{{ isZh ? '自定义' : 'Custom' }}</option>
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

    <!-- Group 5: 拼写检查与词典 -->
    <div class="settings-group">
      <div class="settings-group__title">{{ isZh ? '拼写检查与词典' : 'Spellcheck & Dictionaries' }}</div>
      <div class="settings-group__card">
        <!-- Row: 离线 Hunspell 拼写检查 -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="spellcheck">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.spellcheckEnabled') }}</span>
            <p class="setting-row__hint">{{ isZh ? '基于本地词典对英文及多语言拼写错误进行波浪线标记' : 'Highlight spelling mistakes using offline Hunspell dictionaries' }}</p>
          </div>
          <div class="setting-row__control">
            <input type="checkbox" :checked="settings.spellcheckEnabled" @change="settings.toggleSpellcheckEnabled()" />
          </div>
        </label>

        <!-- Row: 拼写校对词典语言 (仅开启时展开) -->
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

        <!-- Row: 浏览器原生拼写检查 -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.spellCheck') }}</span>
            <p class="setting-row__hint">{{ isZh ? '调用操作系统 Webview 底层原生输入拼写校正' : 'Use system webview native input spellcheck' }}</p>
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

        <!-- Row: 图床服务商 -->
        <div class="setting-row" data-setting-anchor="imageUpload">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.imageUploaderSection') }}</label>
            <p class="setting-row__hint">{{ isZh ? '配置图片粘贴或插入时自动上传到的外部云存储或 CDN' : 'Upload images to cloud storage / CDN on insert or paste' }}</p>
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

        <!-- Row: 全局速记热键状态 (仅桌面端) -->
        <div v-if="!isPhoneOrTablet && settings.inboxWorkflowEnabled" class="setting-row">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ isZh ? '全局速记浮窗 (快速捕获)' : 'Global Quick Capture' }}</span>
            <p class="setting-row__hint">{{ isZh ? '在任何应用中按下热键唤出极简速记浮窗，随时记录灵感直达待整理箱。' : 'Press hotkey anywhere across desktop to record thoughts straight into Inbox.' }}</p>
          </div>
          <div class="setting-row__control">
            <kbd v-if="settings.quickCaptureEnabled && settings.quickCaptureShortcut" class="kb-chip">
              {{ formatTauriChord(settings.quickCaptureShortcut, macChord) }}
            </kbd>
            <span v-else-if="!settings.quickCaptureEnabled" class="inbox-qc-disabled-text">
              {{ isZh ? '已停用' : 'Disabled' }}
            </span>
            <span v-else class="inbox-qc-disabled-text">
              {{ isZh ? '未绑定' : 'Unbound' }}
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
@import './settings-common.css';

.settings-tab-pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.settings-group {
  display: flex;
  flex-direction: column;
  margin-bottom: 0;
}

.settings-group__title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin: 0 0 6px 2px;
}

.settings-group__card {
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.02);
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
  transition: background-color 0.12s ease;
  margin: 0;
}

.setting-row:last-child {
  border-bottom: none;
}

.setting-row--clickable {
  cursor: pointer;
  user-select: none;
}

.setting-row:hover {
  background: color-mix(in srgb, var(--bg-hover) 40%, transparent);
}

.setting-row__info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.setting-row__title {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text);
  line-height: 1.35;
}

.setting-row__hint {
  font-size: 10.5px;
  color: var(--text-faint);
  line-height: 1.35;
  margin: 0;
}

.setting-row__control {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.setting-row select,
.setting-compact-select {
  width: 140px;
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
}

/* Micro Toggle Switch (Export Tab Parity) */
.setting-row input[type='checkbox'],
.micro-toggle {
  appearance: none;
  -webkit-appearance: none;
  width: 30px !important;
  height: 17px !important;
  border-radius: 17px !important;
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
  width: 11px !important;
  height: 11px !important;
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
  transform: translateX(13px) !important;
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
  padding: 1px 5px;
  border-radius: 3px;
  cursor: pointer;
  white-space: nowrap;
}

.setting-val-badge--modified {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, var(--bg));
}

.btn-setting {
  height: 26px;
  padding: 3px 10px;
  font-size: 11.5px;
  border-radius: 4px;
  border: 1px solid var(--border-faint, rgba(128, 128, 128, 0.25));
  background: var(--bg);
  color: var(--text);
  cursor: pointer;
}

.btn-setting:hover {
  background: var(--bg-hover);
  border-color: var(--accent);
}

.setting-pomodoro-ctrl {
  display: flex;
  align-items: center;
  gap: 6px;
}
.setting-pomodoro-ctrl select {
  width: 90px;
  height: 27px;
  font-size: 11.5px;
}
.setting-pomodoro-ctrl .setting-num-input {
  width: 52px;
  height: 27px;
  padding: 2px 6px;
  border: 1px solid var(--border-faint, rgba(128, 128, 128, 0.25));
  background: var(--bg);
  color: var(--text);
  border-radius: 4px;
  font-size: 11.5px;
  box-sizing: border-box;
}
.setting-unit {
  font-size: 11px;
  color: var(--text-muted);
}
.setting-text-input {
  width: 100%;
  max-width: 240px;
  height: 27px;
  padding: 2px 8px;
  border: 1px solid var(--border-faint, rgba(128, 128, 128, 0.25));
  background: var(--bg);
  color: var(--text);
  border-radius: 4px;
  font-size: 11.5px;
  box-sizing: border-box;
  outline: none;
}
.setting-text-input:focus {
  border-color: var(--accent);
}
.setting-text-input--mono {
  font-family: 'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace;
  font-size: 11px;
}
.kb-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  font-size: 11px;
  font-family: 'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace;
  background: var(--bg);
  border: 1px solid var(--border-faint, rgba(128, 128, 128, 0.25));
  border-radius: 4px;
  color: var(--text);
}
.inbox-qc-disabled-text {
  font-size: 11px;
  color: var(--text-faint);
}
</style>
