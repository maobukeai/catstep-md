<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useSettingsStore, buildEditorFontStack } from '../../stores/settings';
import { useThemesStore, resolveThemeTone } from '../../stores/themes';
import { useToastsStore } from '../../stores/toasts';
import { useI18n } from '../../i18n';
import { themeLabels, allThemeLabels, isValidTheme } from '../../lib/themes';
import { reloadAllCustomStyles, loadCustomTheme } from '../../lib/custom-theme';
import { pickFile } from '../../lib/user-pick';
import { useViewport } from '../../composables/useViewport';
import { isMobile } from '../../lib/platform';
import ThemeMarketplace from '../ThemeMarketplace.vue';
import SettingSlider from './SettingSlider.vue';
import type { Theme } from '../../types';

const { t } = useI18n();
const settings = useSettingsStore();
const themesStore = useThemesStore();
const toasts = useToastsStore();
const { isNarrow } = useViewport();
const isMobilePlatform = isMobile();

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

const bgOpacitySliderRef = ref<InstanceType<typeof SettingSlider>>();
const bgBlurSliderRef = ref<InstanceType<typeof SettingSlider>>();
const fontSizeSliderRef = ref<InstanceType<typeof SettingSlider>>();
const lineHeightSliderRef = ref<InstanceType<typeof SettingSlider>>();
const uiFontSizeSliderRef = ref<InstanceType<typeof SettingSlider>>();
const paragraphSpacingSliderRef = ref<InstanceType<typeof SettingSlider>>();
const globalZoomSliderRef = ref<InstanceType<typeof SettingSlider>>();

const themeMarketplaceOpen = ref(false);
function openThemeMarketplace() {
  themeMarketplaceOpen.value = true;
}

async function pickCustomCss() {
  const path = await pickFile({
    filters: [{ name: 'CSS', extensions: ['css'] }],
  });
  if (path) {
    settings.setCustomCssPath(path);
    toasts.success(t('settings.customCssLoaded'));
  }
}

const isCssRefreshing = ref(false);
const CSS_REFRESH_MIN_MS = 700;

async function refreshCustomCss() {
  if (!settings.customCssPath || isCssRefreshing.value) return;
  const startedAt = Date.now();
  isCssRefreshing.value = true;
  try {
    const applied = await loadCustomTheme(settings.customCssPath);
    if (applied) toasts.success(t('settings.customCssReloaded'));
    else toasts.error(t('settings.customCssReloadFailed'));
  } finally {
    const elapsed = Date.now() - startedAt;
    const revs = Math.max(1, Math.ceil(elapsed / CSS_REFRESH_MIN_MS));
    const remaining = revs * CSS_REFRESH_MIN_MS - elapsed;
    if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));
    isCssRefreshing.value = false;
  }
}

async function refreshCustomThemes() {
  await themesStore.refreshInstalled();
  await reloadAllCustomStyles(settings.customCssPath);
  toasts.success(t('settings.themeRefreshed'));
}

const currentThemeSelectValue = computed(() =>
  settings.activeCustomThemeId ? `custom:${settings.activeCustomThemeId}` : settings.theme
);

function onThemeSelectChange(val: string) {
  if (val.startsWith('custom:')) {
    const customId = val.slice(7);
    const found = themesStore.installed.find((t) => t.id === customId);
    if (found) {
      settings.setActiveCustomThemeId(found.id);
      settings.setCustomCssPath(found.path);
      if (isValidTheme(found.id)) {
        settings.setTheme(found.id as Theme);
      } else {
        const matched = themesStore.manifest?.themes?.find((m) => m.id === found.id);
        const tone = found.tone || (matched?.tags?.includes('dark') || matched?.tags?.includes('black') ? 'dark' : undefined) || resolveThemeTone(found);
        settings.setTheme(tone === 'dark' ? 'night' : 'github-light');
      }
    }
  } else {
    settings.setActiveCustomThemeId('');
    settings.setCustomCssPath('');
    settings.setTheme(val as Theme);
  }
}

async function pickWallpaper(mode: 'light' | 'dark' = 'light') {
  const path = await pickFile({
    filters: [{ name: 'Image', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
  });
  if (path) {
    try {
      const savedPath = await themesStore.saveWallpaper(path);
      if (mode === 'dark') {
        settings.setBgImageDark(savedPath);
        toasts.success(t('settings.wallpaperDarkApplied'));
      } else {
        settings.setBgImage(savedPath);
        settings.setBgType('image');
        toasts.success(t('settings.wallpaperApplied'));
      }
    } catch (e) {
      console.error('Failed to save wallpaper:', e);
      if (mode === 'dark') {
        settings.setBgImageDark(path);
      } else {
        settings.setBgImage(path);
        settings.setBgType('image');
      }
    }
  }
}

function clearWallpaper(mode: 'light' | 'dark' = 'light') {
  if (mode === 'dark') {
    settings.setBgImageDark('');
  } else {
    settings.setBgImage('');
    if (settings.bgType === 'image' && !settings.bgImageDark) {
      settings.setBgType('none');
    }
  }
}

const fontFamilies = [
  // Monospace — for code-heavy editing
  { label: 'JetBrains Mono', value: 'JetBrains Mono' },
  { label: 'SF Mono', value: 'SF Mono' },
  { label: 'Menlo', value: 'Menlo' },
  { label: 'Consolas', value: 'Consolas' },
  { label: 'Fira Code', value: 'Fira Code' },
  // Proportional — for prose / long-form writing
  { label: 'System Sans', value: '-apple-system, "Segoe UI", system-ui, sans-serif' },
  { label: 'Georgia (Serif)', value: 'Georgia' },
  { label: 'Times New Roman (Serif)', value: 'Times New Roman' },
  // Common CJK faces that already ship on the OS
  { label: 'PingFang SC', value: 'PingFang SC' },
  { label: 'Microsoft YaHei', value: 'Microsoft YaHei' },
  { label: 'Source Han Sans', value: 'Source Han Sans SC' },
  { label: 'Source Han Serif', value: 'Source Han Serif SC' },
  // Writing-friendly CJK faces (open source, install separately if missing)
  { label: 'LXGW WenKai 霞鹜文楷', value: 'LXGW WenKai' },
  { label: 'LXGW Bright 霞鹜新晨宋', value: 'LXGW Bright' },
  { label: 'TsangerJinKai 仓耳今楷', value: 'TsangerJinKai03 W04' },
];
const fontFamilyPresetValues = new Set(fontFamilies.map((f) => f.value));
const inCustomMode = ref(!fontFamilyPresetValues.has(settings.fontFamily));
const customFontFamily = ref(inCustomMode.value ? settings.fontFamily : '');

function onSelectFontFamily(v: string) {
  if (v === '__custom__') {
    inCustomMode.value = true;
    return;
  }
  inCustomMode.value = false;
  customFontFamily.value = '';
  settings.setFontFamily(v);
}

function onCustomFontInput(v: string) {
  customFontFamily.value = v;
  if (v.trim()) settings.setFontFamily(v.trim());
}

const fontFamilySelectValue = computed(() =>
  inCustomMode.value ? '__custom__' : settings.fontFamily
);

onMounted(() => {
  void themesStore.refreshInstalled();
});
</script>

<template>
  <div class="settings-tab-pane">
    <!-- Group 1: 语言与外观 -->
    <div class="settings-group">
      <div class="settings-group__title">{{ t('settings.groupAppearance') }}</div>
      <div class="settings-group__card">
        <!-- Row: Language -->
        <div class="setting-row" data-setting-anchor="language">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.language') }}</label>
          </div>
          <div class="setting-row__control">
            <select
              :value="settings.language"
              @change="settings.setLanguage(($event.target as HTMLSelectElement).value as any)"
            >
              <option value="en">English</option>
              <option value="zh">中文</option>
              <option value="ja">日本語</option>
              <option value="ko">한국어</option>
              <option value="de">Deutsch</option>
              <option value="fr">Français</option>
              <option value="es">Español</option>
              <option value="pt">Português</option>
              <option value="it">Italiano</option>
              <option value="pl">Polski</option>
              <option value="nl">Nederlands</option>
              <option value="tr">Türkçe</option>
              <option value="sv">Svenska</option>
              <option value="uk">Українська</option>
            </select>
          </div>
        </div>

        <!-- Row: Theme (3-in-1 Compact) -->
        <div class="setting-row setting-theme-row" data-setting-anchor="theme">
          <div class="setting-row__info">
            <div class="setting-theme-title-line" data-setting-anchor="frontmatter">
              <label class="setting-row__title">{{ t('settings.theme') }}</label>
              <label
                class="setting-inline-check"
                :class="{ 'setting-inline-check--active': settings.perNoteThemeEnabled }"
                :title="t('settings.perNoteThemeHint')"
              >
                <input
                  type="checkbox"
                  :checked="settings.perNoteThemeEnabled"
                  @change="settings.setPerNoteThemeEnabled(($event.target as HTMLInputElement).checked)"
                />
                <span>{{ t('settings.perNoteTheme') }}</span>
              </label>
            </div>
            <p class="setting-row__hint">{{ t('settings.appearanceHint') }}</p>
            <div v-if="settings.customCssPath" class="custom-css-path-badge" style="margin-top: 4px; display: inline-flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-muted); background: var(--bg-hover); padding: 2px 7px; border-radius: 4px; max-width: 100%; word-break: break-all;">
              <span>CSS: {{ settings.customCssPath }}</span>
              <button
                type="button"
                style="border: none; background: transparent; cursor: pointer; color: var(--accent); padding: 0 2px; font-size: 11px; line-height: 1;"
                :title="t('settings.themeReload')"
                :disabled="isCssRefreshing"
                @click="refreshCustomCss"
              >
                [{{ t('settings.themeReload') }}]
              </button>
              <button
                type="button"
                style="border: none; background: transparent; cursor: pointer; color: var(--text-faint); padding: 0 2px; font-size: 11px; line-height: 1;"
                :title="t('settings.themeClear')"
                @click="settings.setCustomCssPath(''); settings.setActiveCustomThemeId('')"
              >
                [{{ t('settings.themeClear') }}]
              </button>
            </div>
          </div>
          <div class="setting-row__control setting-theme-control">
            <div class="setting-theme-top-bar">
              <select
                class="setting-theme-select"
                :value="currentThemeSelectValue"
                @change="onThemeSelectChange(($event.target as HTMLSelectElement).value)"
              >
                <optgroup :label="t('settings.themeOfficialGroup')">
                  <option v-for="th in themeLabels" :key="th.value" :value="th.value">{{ th.label }}</option>
                </optgroup>
                <optgroup
                  v-if="!settings.activeCustomThemeId && !themeLabels.some((d) => d.value === settings.theme) && allThemeLabels.some((a) => a.value === settings.theme)"
                  :label="t('settings.themeActiveGroup')"
                >
                  <option :value="settings.theme">
                    {{ allThemeLabels.find((a) => a.value === settings.theme)?.label || settings.theme }}
                  </option>
                </optgroup>
                <optgroup v-if="themesStore.installed.length > 0" :label="t('settings.themeInstalledGroup')">
                  <option
                    v-for="cth in themesStore.installed"
                    :key="cth.id"
                    :value="`custom:${cth.id}`"
                  >
                    {{ cth.name || cth.id }}
                  </option>
                </optgroup>
              </select>
              <button
                type="button"
                class="btn-setting btn-setting--marketplace"
                @click="openThemeMarketplace"
              >
                {{ t('settings.themeMarketplaceBtn') }}
              </button>
              <button
                v-if="isNarrow"
                type="button"
                class="btn-setting btn-setting--icon"
                :title="t('settings.themeRefreshBtn')"
                @click="refreshCustomThemes()"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                  <path d="M3 3v5h5"/>
                  <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/>
                  <path d="M16 21h5v-5"/>
                </svg>
              </button>
            </div>
            <div v-if="!isMobilePlatform && !isNarrow" class="setting-theme-subactions">
              <button type="button" class="btn-setting-link" @click="pickCustomCss">
                {{ t('settings.themeImportBtn') }}
              </button>
              <span class="setting-subactions-dot">·</span>
              <button type="button" class="btn-setting-link" @click="themesStore.openThemeFolder()">
                {{ t('settings.themeFolderBtn') }}
              </button>
              <span class="setting-subactions-dot">·</span>
              <button type="button" class="btn-setting-link" @click="themesStore.openUserCss()">
                {{ t('settings.themeUserCssBtn') }}
              </button>
              <span class="setting-subactions-dot">·</span>
              <button type="button" class="btn-setting-link" @click="refreshCustomThemes()">
                {{ t('settings.themeRefreshBtn') }}
              </button>
            </div>
          </div>
        </div>

        <!-- Row: Canvas Background -->
        <div class="setting-row" data-setting-anchor="wallpaper">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.bgTitle') }}</label>
            <p class="setting-row__hint">{{ t('settings.bgHint') }}</p>
          </div>
          <div class="setting-row__control">
            <select
              :value="settings.bgType"
              @change="settings.setBgType(($event.target as HTMLSelectElement).value as any)"
            >
              <option value="none">{{ t('settings.bgModeNone') }}</option>
              <option value="texture">{{ t('settings.bgModeTexture') }}</option>
              <option value="image">{{ t('settings.bgModeImage') }}</option>
            </select>
          </div>
        </div>

        <!-- Row: Texture Style Preset -->
        <div v-if="settings.bgType === 'texture'" class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.textureTitle') }}</label>
            <p class="setting-row__hint">{{ t('settings.textureHint') }}</p>
          </div>
          <div class="setting-row__control">
            <select
              :value="settings.bgTexture"
              @change="settings.setBgTexture(($event.target as HTMLSelectElement).value as any)"
            >
              <option value="paper">{{ t('settings.texturePaper') }}</option>
              <option value="grid">{{ t('settings.textureGrid') }}</option>
              <option value="dots">{{ t('settings.textureDots') }}</option>
              <option value="linen">{{ t('settings.textureLinen') }}</option>
            </select>
          </div>
        </div>

        <!-- Row: Wallpaper Images & Fit Mode (Compact Combined) -->
        <template v-if="settings.bgType === 'image'">
          <div class="setting-row setting-row--stack-mobile">
            <div class="setting-row__info">
              <label class="setting-row__title">{{ t('settings.wallpaperTitle') }}</label>
              <p class="setting-row__hint">
                {{ t('settings.wallpaperHint') }}
              </p>
            </div>
            <div class="setting-row__control setting-actions-row">
              <!-- Light Wallpaper Button -->
              <button
                type="button"
                class="btn-setting"
                :title="settings.bgImage ? t('settings.wallpaperLightSet') : t('settings.wallpaperLight')"
                @click="pickWallpaper('light')"
              >
                {{ settings.bgImage ? t('settings.wallpaperLightSet') : t('settings.wallpaperLight') }}
              </button>
              <button
                v-if="settings.bgImage"
                type="button"
                class="btn-setting btn-setting--danger"
                :title="t('settings.wallpaperClear')"
                @click="clearWallpaper('light')"
              >
                {{ t('settings.wallpaperClear') }}
              </button>

              <!-- Dark Wallpaper Button -->
              <button
                type="button"
                class="btn-setting"
                :title="settings.bgImageDark ? t('settings.wallpaperDarkSet') : t('settings.wallpaperDark')"
                @click="pickWallpaper('dark')"
              >
                {{ settings.bgImageDark ? t('settings.wallpaperDarkSet') : t('settings.wallpaperDark') }}
              </button>
              <button
                v-if="settings.bgImageDark"
                type="button"
                class="btn-setting btn-setting--danger"
                :title="t('settings.wallpaperClear')"
                @click="clearWallpaper('dark')"
              >
                {{ t('settings.wallpaperClear') }}
              </button>

              <!-- Fit Mode Select -->
              <select
                :value="settings.bgFit || 'cover'"
                @change="settings.setBgFit(($event.target as HTMLSelectElement).value as any)"
                class="setting-wallpaper-fit-select"
                :title="t('settings.wallpaperFit')"
              >
                <option value="cover">{{ t('settings.wallpaperFitCover') }}</option>
                <option value="contain">{{ t('settings.wallpaperFitContain') }}</option>
                <option value="stamp">{{ t('settings.wallpaperFitStamp') }}</option>
                <option value="tile">{{ t('settings.wallpaperFitTile') }}</option>
              </select>

              <button
                v-if="!isMobilePlatform && !isNarrow"
                type="button"
                class="btn-setting-link"
                @click="themesStore.openWallpapersFolder()"
              >
                {{ t('settings.wallpaperFolder') }}
              </button>
            </div>
          </div>

          <!-- Dual Sliders: Opacity & Blur Matrix (2-column compact) -->
          <div class="settings-typography-grid">
            <div
              class="settings-typo-cell"
              tabindex="0"
              @mouseenter="bgOpacitySliderRef?.activate()"
              @keydown.enter.prevent="bgOpacitySliderRef?.resetToDefault(); settings.setBgOpacity(25)"
            >
              <div class="settings-typo-cell__header">
                <span class="settings-typo-cell__title">{{ t('settings.wallpaperOpacity') }}</span>
                <span
                  class="setting-val-badge"
                  :class="{ 'setting-val-badge--modified': settings.bgOpacity !== 25 }"
                  :title="t('settingsPreview.sliderResetHint', { value: '25%' })"
                  @click="bgOpacitySliderRef?.resetToDefault(); settings.setBgOpacity(25)"
                >
                  {{ settings.bgOpacity }}%
                </span>
              </div>
              <div class="settings-typo-cell__slider">
                <SettingSlider
                  ref="bgOpacitySliderRef"
                  :model-value="settings.bgOpacity"
                  :min="0"
                  :max="100"
                  :step="5"
                  :default-value="25"
                  unit="%"
                  @update:model-value="settings.setBgOpacity"
                />
              </div>
            </div>

            <div
              class="settings-typo-cell"
              tabindex="0"
              @mouseenter="bgBlurSliderRef?.activate()"
              @keydown.enter.prevent="bgBlurSliderRef?.resetToDefault(); settings.setBgBlur(0)"
            >
              <div class="settings-typo-cell__header">
                <span class="settings-typo-cell__title">{{ t('settings.wallpaperBlur') }}</span>
                <span
                  class="setting-val-badge"
                  :class="{ 'setting-val-badge--modified': settings.bgBlur !== 0 }"
                  :title="t('settingsPreview.sliderResetHint', { value: '0px' })"
                  @click="bgBlurSliderRef?.resetToDefault(); settings.setBgBlur(0)"
                >
                  {{ settings.bgBlur }}px
                </span>
              </div>
              <div class="settings-typo-cell__slider">
                <SettingSlider
                  ref="bgBlurSliderRef"
                  :model-value="settings.bgBlur"
                  :min="0"
                  :max="30"
                  :step="1"
                  :default-value="0"
                  unit="px"
                  @update:model-value="settings.setBgBlur"
                />
              </div>
            </div>
          </div>
        </template>

        <!-- Row: Typography (Body Font + Code Font Dual) -->
        <div class="setting-row setting-fonts-row" data-setting-anchor="fontFamily">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.typographyTitle') }}</label>
            <p class="setting-row__hint">{{ t('settings.typographyHint') }}</p>
          </div>
          <div class="setting-row__control setting-fonts-dual">
            <!-- Body Font Column -->
            <div class="setting-font-col">
              <span class="setting-font-tag">{{ t('settings.fontBody') }}</span>
              <div class="setting-font-field-wrap">
                <select :value="fontFamilySelectValue" @change="onSelectFontFamily(($event.target as HTMLSelectElement).value)">
                  <option v-for="f in fontFamilies" :key="f.label" :value="f.value">{{ f.label }}</option>
                  <option value="__custom__">{{ t('settings.customFont') }}</option>
                </select>
                <input
                  v-if="fontFamilySelectValue === '__custom__'"
                  type="text"
                  :placeholder="t('settings.customFontPlaceholder')"
                  :value="customFontFamily"
                  @input="onCustomFontInput(($event.target as HTMLInputElement).value)"
                  class="setting-custom-font-input"
                  style="margin-top: 4px;"
                />
              </div>
            </div>

            <!-- Code Font Column -->
            <div class="setting-font-col">
              <span class="setting-font-tag">{{ t('settings.fontCode') }}</span>
              <div class="setting-font-field-wrap">
                <input
                  type="text"
                  :placeholder="t('settings.codeFontFamilyPlaceholder')"
                  :value="settings.codeFontFamily"
                  @input="settings.setCodeFontFamily(($event.target as HTMLInputElement).value)"
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Group 2: 排版与字号 -->
    <div class="settings-group">
      <div class="settings-group__title">{{ t('settings.groupTypography') }}</div>
      <div class="settings-group__card">
        <!-- Live Typography Micro-Preview Card -->
        <div class="live-typo-preview" data-testid="general-live-typo-preview">
          <div class="live-typo-preview__bar">
            <span class="live-typo-preview__label">
              <span class="live-typo-preview__dot" aria-hidden="true"></span>
              {{ t('settingsPreview.liveCardTitle') }}
            </span>
            <div class="live-typo-preview__chips">
              <span class="live-typo-chip">{{ settings.fontSize }}px</span>
              <span class="live-typo-chip">LH {{ settings.lineHeight }}</span>
              <span class="live-typo-chip live-typo-chip--font">{{ settings.fontFamily || 'System' }}</span>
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
              <span class="live-typo-gutter" aria-hidden="true">01</span>
              <div
                class="live-typo-heading"
                :style="{ fontFamily: livePreviewHeadingFont, marginBottom: `${Math.max(0.25, settings.paragraphSpacing * 0.45)}em` }"
              >
                {{ t('settingsPreview.sampleHeading') }}
              </div>
            </div>
            <div class="live-typo-line">
              <span class="live-typo-gutter" aria-hidden="true">02</span>
              <p class="live-typo-body">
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

        <!-- Typography Metrics 2x2 Grid -->
        <div class="settings-typography-grid">
          <!-- Cell 1: Editor Font Size -->
          <div
            class="settings-typo-cell"
            tabindex="0"
            data-setting-anchor="fontSize"
            @mouseenter="fontSizeSliderRef?.activate()"
            @keydown.enter.prevent="fontSizeSliderRef?.resetToDefault(); settings.setFontSize(14)"
          >
            <div class="settings-typo-cell__header">
              <span class="settings-typo-cell__title">{{ t('settings.fontSize') }}</span>
              <span
                class="setting-val-badge"
                :class="{ 'setting-val-badge--modified': settings.fontSize !== 14 }"
                :title="t('settingsPreview.sliderResetHint', { value: '14px' })"
                @click="fontSizeSliderRef?.resetToDefault(); settings.setFontSize(14)"
              >
                {{ settings.fontSize }}px
              </span>
            </div>
            <div class="settings-typo-cell__slider">
              <SettingSlider
                ref="fontSizeSliderRef"
                :model-value="settings.fontSize"
                :min="10"
                :max="28"
                :step="1"
                :default-value="14"
                unit="px"
                @update:model-value="settings.setFontSize"
              />
            </div>
          </div>

          <!-- Cell 2: Line Height -->
          <div
            class="settings-typo-cell"
            tabindex="0"
            @mouseenter="lineHeightSliderRef?.activate()"
            @keydown.enter.prevent="lineHeightSliderRef?.resetToDefault(); settings.setLineHeight(1.75)"
          >
            <div class="settings-typo-cell__header">
              <span class="settings-typo-cell__title">{{ t('settings.lineHeight') }}</span>
              <span
                class="setting-val-badge"
                :class="{ 'setting-val-badge--modified': settings.lineHeight !== 1.75 }"
                :title="t('settingsPreview.sliderResetHint', { value: '1.75' })"
                @click="lineHeightSliderRef?.resetToDefault(); settings.setLineHeight(1.75)"
              >
                {{ settings.lineHeight }}
              </span>
            </div>
            <div class="settings-typo-cell__slider">
              <SettingSlider
                ref="lineHeightSliderRef"
                :model-value="settings.lineHeight"
                :min="1.3"
                :max="2.4"
                :step="0.05"
                :default-value="1.75"
                @update:model-value="settings.setLineHeight"
              />
            </div>
          </div>

          <!-- Cell 3: UI Font Size -->
          <div
            class="settings-typo-cell"
            tabindex="0"
            @mouseenter="uiFontSizeSliderRef?.activate()"
            @keydown.enter.prevent="uiFontSizeSliderRef?.resetToDefault(); settings.setUiFontSize(13)"
          >
            <div class="settings-typo-cell__header">
              <span class="settings-typo-cell__title">{{ t('settings.uiFontSize') }}</span>
              <span
                class="setting-val-badge"
                :class="{ 'setting-val-badge--modified': settings.uiFontSize !== 13 }"
                :title="t('settingsPreview.sliderResetHint', { value: '13px' })"
                @click="uiFontSizeSliderRef?.resetToDefault(); settings.setUiFontSize(13)"
              >
                {{ settings.uiFontSize }}px
              </span>
            </div>
            <div class="settings-typo-cell__slider">
              <SettingSlider
                ref="uiFontSizeSliderRef"
                :model-value="settings.uiFontSize"
                :min="10"
                :max="20"
                :step="1"
                :default-value="13"
                unit="px"
                @update:model-value="settings.setUiFontSize"
              />
            </div>
          </div>

          <!-- Cell 4: Paragraph Spacing -->
          <div
            class="settings-typo-cell"
            tabindex="0"
            @mouseenter="paragraphSpacingSliderRef?.activate()"
            @keydown.enter.prevent="paragraphSpacingSliderRef?.resetToDefault(); settings.setParagraphSpacing(1.0)"
          >
            <div class="settings-typo-cell__header">
              <span class="settings-typo-cell__title">{{ t('settings.paragraphSpacing') }}</span>
              <span
                class="setting-val-badge"
                :class="{ 'setting-val-badge--modified': settings.paragraphSpacing !== 1.0 }"
                :title="t('settingsPreview.sliderResetHint', { value: '1.0em' })"
                @click="paragraphSpacingSliderRef?.resetToDefault(); settings.setParagraphSpacing(1.0)"
              >
                {{ settings.paragraphSpacing }}em
              </span>
            </div>
            <div class="settings-typo-cell__slider">
              <SettingSlider
                ref="paragraphSpacingSliderRef"
                :model-value="settings.paragraphSpacing"
                :min="0.4"
                :max="2.0"
                :step="0.1"
                :default-value="1.0"
                unit="em"
                @update:model-value="settings.setParagraphSpacing"
              />
            </div>
          </div>
        </div>

        <!-- Row 3: Global Zoom + Wheel Zoom -->
        <div
          class="setting-row"
          tabindex="0"
          @mouseenter="globalZoomSliderRef?.activate()"
          @keydown.enter.prevent="globalZoomSliderRef?.resetToDefault(); settings.resetZoom()"
        >
          <div class="setting-row__info">
            <div class="setting-theme-title-line">
              <label class="setting-row__title">{{ t('settings.globalZoom') }}</label>
              <label
                v-if="!isMobilePlatform && !isNarrow"
                class="setting-inline-check"
                :class="{ 'setting-inline-check--active': settings.wheelZoomEnabled }"
                :title="t('settings.wheelZoomHint')"
              >
                <input
                  type="checkbox"
                  :checked="settings.wheelZoomEnabled"
                  @change="settings.setWheelZoomEnabled(($event.target as HTMLInputElement).checked)"
                />
                <span>{{ t('settings.wheelZoom') }}</span>
              </label>
            </div>
            <p class="setting-row__hint">{{ t('settings.globalZoomHint') }}</p>
          </div>
          <div class="setting-row__control">
            <div class="setting-slider-ctrl">
              <SettingSlider
                ref="globalZoomSliderRef"
                :model-value="settings.globalZoom || 1"
                :min="0.75"
                :max="2.5"
                :step="0.05"
                :default-value="1"
                unit="x"
                @update:model-value="settings.setGlobalZoom"
              />
              <span
                class="setting-val-badge"
                :class="{ 'setting-val-badge--modified': (settings.globalZoom || 1) !== 1 }"
                :title="t('settingsPreview.sliderResetHint', { value: '100%' })"
                @click="globalZoomSliderRef?.resetToDefault(); settings.resetZoom()"
              >
                {{ Math.round((settings.globalZoom || 1) * 100) }}%
              </span>
              <button
                type="button"
                class="link-button"
                @click="globalZoomSliderRef?.resetToDefault(); settings.resetZoom()"
              >
                {{ t('settings.globalZoomReset') }}
              </button>
            </div>
          </div>
        </div>

        <!-- Row 4: Heading Serif Toggle -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.serifHeadings') }}</span>
            <p class="setting-row__hint">{{ t('settings.serifHeadingsHint') }}</p>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              :checked="settings.headingFontSerif"
              @change="settings.toggleHeadingFontSerif()"
            />
          </div>
        </label>
      </div>
    </div>


    <!-- Theme Marketplace Modal -->
    <ThemeMarketplace
      :open="themeMarketplaceOpen"
      @close="themeMarketplaceOpen = false"
    />
  </div>
</template>

<style scoped>
@import './settings-common.css';

.settings-tab-pane {
  display: flex;
  flex-direction: column;
}

.live-typo-preview {
  position: relative;
  padding: 12px 14px 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 62%, transparent);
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
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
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
</style>

<style>
:root.narrow-viewport .live-typo-preview {
  padding: 10px 12px 12px;
}

:root.narrow-viewport .live-typo-preview__stage {
  padding: 10px 11px;
}

:root.narrow-viewport .live-typo-chip--font {
  max-width: 120px;
}
</style>
