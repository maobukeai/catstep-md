<script setup lang="ts">
import { ref, computed } from 'vue';
import { useSettingsStore } from '../../stores/settings';
import { useToastsStore } from '../../stores/toasts';
import { useI18n } from '../../i18n';
import { useViewport } from '../../composables/useViewport';
import { isMobile } from '../../lib/platform';
import CitationPickerSettings from '../CitationPickerSettings.vue';
import SettingSlider from './SettingSlider.vue';

const { t } = useI18n();
const settings = useSettingsStore();
const toasts = useToastsStore();
const { isNarrow } = useViewport();
const isMobilePlatform = isMobile();
const pdfFontSizeSliderRef = ref<InstanceType<typeof SettingSlider>>();

interface ExportLayoutPreset {
  id: 'a4' | 'wechat' | 'academic' | 'slides';
  titleKey: string;
  descKey: string;
  spec: string;
  shape: 'portrait' | 'mobile' | 'academic' | 'landscape';
  apply: () => void;
}

const exportPresets: ExportLayoutPreset[] = [
  {
    id: 'a4',
    titleKey: 'settingsPreview.presetA4',
    descKey: 'settingsPreview.presetA4Desc',
    spec: 'A4 · 15mm · 11pt',
    shape: 'portrait',
    apply: () => {
      settings.setPdfDefaults({
        pageSize: 'A4',
        margin: 'Normal',
        fontSize: 11,
        footer: true,
        codeTheme: 'light',
        compression: 'medium',
      });
      settings.setPrintTheme('light');
      settings.setDocxPreset('report');
      settings.setPreviewMaxWidth(760);
    },
  },
  {
    id: 'wechat',
    titleKey: 'settingsPreview.presetWechat',
    descKey: 'settingsPreview.presetWechatDesc',
    spec: 'A5 · 10mm · 14pt',
    shape: 'mobile',
    apply: () => {
      settings.setPdfDefaults({
        pageSize: 'A5',
        margin: 'Narrow',
        fontSize: 14,
        footer: false,
        codeTheme: 'preview',
        compression: 'medium',
      });
      settings.setPrintTheme('follow');
      settings.setDocxPreset('plain');
      settings.setPreviewMaxWidth(540);
    },
  },
  {
    id: 'academic',
    titleKey: 'settingsPreview.presetAcademic',
    descKey: 'settingsPreview.presetAcademicDesc',
    spec: 'A4 · 25mm · 10pt',
    shape: 'academic',
    apply: () => {
      settings.setPdfDefaults({
        pageSize: 'A4',
        margin: 'Wide',
        fontSize: 10,
        footer: true,
        codeTheme: 'light',
        compression: 'low',
      });
      settings.setPrintTheme('light');
      settings.setDocxPreset('academic');
      settings.setPreviewMaxWidth(720);
    },
  },
  {
    id: 'slides',
    titleKey: 'settingsPreview.presetSlides',
    descKey: 'settingsPreview.presetSlidesDesc',
    spec: '297×210mm · 10mm · 12pt',
    shape: 'landscape',
    apply: () => {
      settings.setPdfDefaults({
        pageSize: 'Custom',
        customWidthMm: 297,
        customHeightMm: 210,
        margin: 'Narrow',
        fontSize: 12,
        footer: true,
        codeTheme: 'preview',
        compression: 'medium',
      });
      settings.setPrintTheme('follow');
      settings.setDocxPreset('report');
      settings.setPreviewMaxWidth(1080);
    },
  },
];

const activeExportPresetId = computed<ExportLayoutPreset['id'] | null>(() => {
  const p = settings.pdfDefaults;
  if (p.pageSize === 'A4' && p.margin === 'Normal' && p.fontSize === 11) return 'a4';
  if (p.pageSize === 'A5' && p.margin === 'Narrow' && p.fontSize === 14) return 'wechat';
  if (p.pageSize === 'A4' && p.margin === 'Wide' && p.fontSize === 10) return 'academic';
  if (
    p.pageSize === 'Custom' &&
    p.customWidthMm === 297 &&
    p.customHeightMm === 210 &&
    p.margin === 'Narrow' &&
    p.fontSize === 12
  ) {
    return 'slides';
  }
  return null;
});

function applyExportPreset(preset: ExportLayoutPreset) {
  preset.apply();
  toasts.success(t('settingsPreview.presetApplied', { name: t(preset.titleKey) }));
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

const pdfMmRangeError = ref(false);

function onCustomMmChange(
  field:
    | 'customWidthMm'
    | 'customHeightMm'
    | 'customMarginTopMm'
    | 'customMarginRightMm'
    | 'customMarginBottomMm'
    | 'customMarginLeftMm',
  raw: string,
) {
  const n = Number(raw);
  const isMargin = field.startsWith('customMargin');
  const min = isMargin ? 5 : 50;
  const max = isMargin ? 100 : 500;
  if (!Number.isFinite(n) || n < min || n > max) {
    pdfMmRangeError.value = true;
  } else {
    pdfMmRangeError.value = false;
  }
  settings.setPdfDefaults({ [field]: n } as any);
}

const pdfFontSelectValue = computed(() =>
  fontFamilyPresetValues.has(settings.pdfDefaults.fontFamily)
    ? settings.pdfDefaults.fontFamily
    : settings.pdfDefaults.fontFamily
      ? '__custom_pdf__'
      : ''
);

function onSelectPdfFont(v: string) {
  if (v === '__custom_pdf__') return;
  settings.setPdfDefaults({ fontFamily: v });
}
</script>

<template>
  <div class="settings-tab-pane">
    <!-- Visual One-Click Export Layout Presets (2x2 Aurora Grid) -->
    <div class="settings-group" data-testid="export-layout-presets">
      <div class="settings-group__title">{{ t('settingsPreview.exportPresetsTitle') }}</div>
      <div class="export-preset-grid">
        <button
          v-for="preset in exportPresets"
          :key="preset.id"
          type="button"
          class="export-preset-card"
          :class="{ 'export-preset-card--active': activeExportPresetId === preset.id }"
          :data-preset-id="preset.id"
          @click="applyExportPreset(preset)"
        >
          <div class="export-preset-card__top">
            <div class="export-preset-wireframe" :class="`export-preset-wireframe--${preset.shape}`" aria-hidden="true">
              <span class="wire-bar wire-bar--title"></span>
              <span class="wire-bar"></span>
              <span class="wire-bar wire-bar--short"></span>
            </div>
            <div class="export-preset-card__head">
              <span class="export-preset-card__title">
                {{ t(preset.titleKey) }}
              </span>
              <span class="export-preset-card__spec">{{ preset.spec }}</span>
            </div>
          </div>
          <p class="export-preset-card__desc">{{ t(preset.descKey) }}</p>
        </button>
      </div>
    </div>

    <!-- Group 1: PDF & Print Layout -->
    <div class="settings-group">
      <div class="settings-group__title">
        {{ t('settings.pdfDefaults.heading') }}
      </div>
      <div class="settings-group__card">
        <!-- Page Size -->
        <div class="setting-row" data-setting-anchor="exportPdf">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.pdfDefaults.pageSize') }}</label>
            <span class="setting-row__desc">
              {{ t('settingsPreview.pdfPageSizeHint') }}
            </span>
            <div v-if="settings.pdfDefaults.pageSize === 'Custom'" class="setting-custom-dimensions">
              <span class="dim-label">{{ t('settingsPreview.dimWidth') }}</span>
              <input
                type="number"
                min="50"
                max="500"
                step="1"
                class="setting-dim-input"
                :value="settings.pdfDefaults.customWidthMm"
                @input="onCustomMmChange('customWidthMm', ($event.target as HTMLInputElement).value)"
                :aria-label="t('settings.pdfDefaults.widthMm')"
              />
              <span class="dim-sep">×</span>
              <span class="dim-label">{{ t('settingsPreview.dimHeight') }}</span>
              <input
                type="number"
                min="50"
                max="500"
                step="1"
                class="setting-dim-input"
                :value="settings.pdfDefaults.customHeightMm"
                @input="onCustomMmChange('customHeightMm', ($event.target as HTMLInputElement).value)"
                :aria-label="t('settings.pdfDefaults.heightMm')"
              />
              <span class="dim-unit">mm</span>
            </div>
          </div>
          <div class="setting-row__control">
            <select
              class="setting-compact-select"
              :value="settings.pdfDefaults.pageSize"
              @change="settings.setPdfDefaults({ pageSize: ($event.target as HTMLSelectElement).value as any })"
            >
              <option value="A4">A4 (210 × 297 mm)</option>
              <option value="A5">A5 (148 × 210 mm)</option>
              <option value="Letter">{{ t('settings.pdfDefaults.letter') }} (8.5 × 11 in)</option>
              <option value="Legal">{{ t('settings.pdfDefaults.legal') }} (8.5 × 14 in)</option>
              <option value="Custom">{{ t('settings.pdfDefaults.custom') }}</option>
            </select>
          </div>
        </div>

        <!-- Margins -->
        <div class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.pdfDefaults.margin') }}</label>
            <span class="setting-row__desc">
              {{ t('settingsPreview.pdfMarginHint') }}
            </span>
            <div v-if="settings.pdfDefaults.margin === 'Custom'" class="setting-custom-margins">
              <label class="dim-field">
                <span class="dim-label">{{ t('settings.pdfDefaults.marginTop') }}</span>
                <input
                  type="number" min="5" max="100" step="1"
                  class="setting-dim-input"
                  :value="settings.pdfDefaults.customMarginTopMm"
                  @input="onCustomMmChange('customMarginTopMm', ($event.target as HTMLInputElement).value)"
                />
                <span class="dim-unit">mm</span>
              </label>
              <label class="dim-field">
                <span class="dim-label">{{ t('settings.pdfDefaults.marginRight') }}</span>
                <input
                  type="number" min="5" max="100" step="1"
                  class="setting-dim-input"
                  :value="settings.pdfDefaults.customMarginRightMm"
                  @input="onCustomMmChange('customMarginRightMm', ($event.target as HTMLInputElement).value)"
                />
                <span class="dim-unit">mm</span>
              </label>
              <label class="dim-field">
                <span class="dim-label">{{ t('settings.pdfDefaults.marginBottom') }}</span>
                <input
                  type="number" min="5" max="100" step="1"
                  class="setting-dim-input"
                  :value="settings.pdfDefaults.customMarginBottomMm"
                  @input="onCustomMmChange('customMarginBottomMm', ($event.target as HTMLInputElement).value)"
                />
                <span class="dim-unit">mm</span>
              </label>
              <label class="dim-field">
                <span class="dim-label">{{ t('settings.pdfDefaults.marginLeft') }}</span>
                <input
                  type="number" min="5" max="100" step="1"
                  class="setting-dim-input"
                  :value="settings.pdfDefaults.customMarginLeftMm"
                  @input="onCustomMmChange('customMarginLeftMm', ($event.target as HTMLInputElement).value)"
                />
                <span class="dim-unit">mm</span>
              </label>
            </div>
            <p v-if="pdfMmRangeError" class="setting-row__err">
              {{ t('settings.pdfDefaults.mmRangeError') }}
            </p>
          </div>
          <div class="setting-row__control">
            <select
              class="setting-compact-select"
              :value="settings.pdfDefaults.margin"
              @change="settings.setPdfDefaults({ margin: ($event.target as HTMLSelectElement).value as any })"
            >
              <option value="Narrow">{{ t('settings.pdfDefaults.marginNarrow') }} (10 mm)</option>
              <option value="Normal">{{ t('settings.pdfDefaults.marginNormal') }} (15 mm)</option>
              <option value="Wide">{{ t('settings.pdfDefaults.marginWide') }} (25 mm)</option>
              <option value="Custom">{{ t('settings.pdfDefaults.custom') }}</option>
            </select>
          </div>
        </div>

        <!-- 打印样式配色 -->
        <div class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.printTheme') }}</label>
            <span class="setting-row__desc">{{ t('settings.printThemeHint') }}</span>
          </div>
          <div class="setting-row__control">
            <select
              class="setting-compact-select"
              :value="settings.printTheme"
              @change="settings.setPrintTheme(($event.target as HTMLSelectElement).value as 'light' | 'dark' | 'follow')"
            >
              <option value="light">{{ t('settings.printThemeLight') }}</option>
              <option value="dark">{{ t('settings.printThemeDark') }}</option>
              <option value="follow">{{ t('settings.printThemeFollow') }}</option>
            </select>
          </div>
        </div>

        <!-- Default Body Font -->
        <div class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.pdfDefaults.fontFamily') }}</label>
            <span class="setting-row__desc">
              {{ t('settingsPreview.pdfFontHint') }}
            </span>
          </div>
          <div class="setting-row__control">
            <select
              class="setting-compact-select setting-compact-select--wide"
              :value="pdfFontSelectValue"
              @change="onSelectPdfFont(($event.target as HTMLSelectElement).value)"
            >
              <option value="">{{ t('settings.pdfDefaults.fontInherit') }}</option>
              <option v-for="f in fontFamilies" :key="f.label" :value="f.value">{{ f.label }}</option>
            </select>
          </div>
        </div>

        <!-- Default Font Size -->
        <div
          class="setting-row"
          tabindex="0"
          @mouseenter="pdfFontSizeSliderRef?.activate()"
          @keydown.enter.prevent="pdfFontSizeSliderRef?.resetToDefault(); settings.setPdfDefaults({ fontSize: 11 })"
        >
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.pdfDefaults.fontSize') }}</label>
            <span class="setting-row__desc">
              {{ t('settingsPreview.pdfFontSizeHint') }}
            </span>
          </div>
          <div class="setting-row__control">
            <div class="setting-slider-ctrl">
              <SettingSlider
                ref="pdfFontSizeSliderRef"
                :model-value="settings.pdfDefaults.fontSize"
                :min="9"
                :max="16"
                :step="1"
                :default-value="11"
                unit="pt"
                @update:model-value="val => settings.setPdfDefaults({ fontSize: val })"
              />
              <span
                class="setting-val-badge"
                :class="{ 'setting-val-badge--modified': settings.pdfDefaults.fontSize !== 11 }"
                :title="t('settingsPreview.sliderResetHint', { value: '11pt' })"
                @click="pdfFontSizeSliderRef?.resetToDefault(); settings.setPdfDefaults({ fontSize: 11 })"
              >
                {{ settings.pdfDefaults.fontSize }}pt
              </span>
            </div>
          </div>
        </div>

        <!-- PDF Code Block Theme -->
        <div class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.pdfDefaults.codeTheme') }}</label>
            <span class="setting-row__desc">{{ t('settings.pdfDefaults.frontmatterHint') }}</span>
          </div>
          <div class="setting-row__control">
            <select
              class="setting-compact-select"
              :value="settings.pdfDefaults.codeTheme"
              @change="settings.setPdfDefaults({ codeTheme: ($event.target as HTMLSelectElement).value as any })"
            >
              <option value="preview">{{ t('settings.pdfDefaults.codeThemePreview') }}</option>
              <option value="light">{{ t('settings.pdfDefaults.codeThemeLight') }}</option>
              <option value="dark">{{ t('settings.pdfDefaults.codeThemeDark') }}</option>
            </select>
          </div>
        </div>

        <!-- PDF Compression -->
        <div class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.pdfDefaults.compression') }}</label>
            <span class="setting-row__desc">{{ t('settings.pdfDefaults.compressionDesc') }}</span>
          </div>
          <div class="setting-row__control">
            <select
              class="setting-compact-select"
              :value="settings.pdfDefaults.compression"
              @change="settings.setPdfDefaults({ compression: ($event.target as HTMLSelectElement).value as any })"
            >
              <option value="medium">{{ t('settings.pdfDefaults.compressionMedium') }}</option>
              <option value="low">{{ t('settings.pdfDefaults.compressionLow') }}</option>
              <option value="high">{{ t('settings.pdfDefaults.compressionHigh') }}</option>
            </select>
          </div>
        </div>

        <!-- Show Page Footer -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.pdfDefaults.footer') }}</span>
            <span class="setting-row__desc">
              {{ t('settingsPreview.pdfFooterHint') }}
            </span>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              class="micro-toggle"
              :checked="settings.pdfDefaults.footer"
              @change="settings.setPdfDefaults({ footer: ($event.target as HTMLInputElement).checked })"
            />
          </div>
        </label>
      </div>
    </div>

    <!-- Group 2: Word (DOCX) & Long Image Export -->
    <div class="settings-group">
      <div class="settings-group__title">
        {{ t('settingsPreview.groupWordImage') }}
      </div>
      <div class="settings-group__card">
        <!-- Word (DOCX) 模板 -->
        <div class="setting-row">
          <div class="setting-row__info">
            <label class="setting-row__title">{{ t('settings.docxPreset') }}</label>
            <span class="setting-row__desc">{{ t('settings.docxPresetHint') }}</span>
          </div>
          <div class="setting-row__control">
            <select
              class="setting-compact-select setting-compact-select--wide"
              :value="settings.docxPreset"
              @change="settings.setDocxPreset(($event.target as HTMLSelectElement).value as 'plain' | 'report' | 'academic')"
            >
              <option value="plain">{{ t('settings.docxPresetPlain') }}</option>
              <option value="report">{{ t('settings.docxPresetReport') }}</option>
              <option value="academic">{{ t('settings.docxPresetAcademic') }}</option>
            </select>
          </div>
        </div>

        <!-- 导出长图附加水印 -->
        <label class="setting-row setting-row--clickable" data-setting-anchor="exportImage">
          <div class="setting-row__info">
            <span class="setting-row__title">{{ t('settings.imageExportBranding') }}</span>
            <span class="setting-row__desc">{{ t('settings.imageExportBrandingHint') }}</span>
          </div>
          <div class="setting-row__control">
            <input
              type="checkbox"
              class="micro-toggle"
              :checked="settings.imageExportBranding"
              @change="settings.toggleImageExportBranding()"
            />
          </div>
        </label>
      </div>
    </div>

    <!-- Group 3: Citation Picker (Desktop Pandoc Academic Only) -->
    <div v-if="!isMobilePlatform && !isNarrow">
      <CitationPickerSettings />
    </div>
  </div>
</template>

<style scoped>
@import './settings-common.css';

/* 2x2 Compact Export Preset Grid */
.export-preset-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.export-preset-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px;
  text-align: left;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--border) 86%, transparent);
  background: var(--bg-elev);
  color: var(--text);
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
  box-sizing: border-box;
  min-width: 0;
}

.export-preset-card:hover {
  border-color: color-mix(in srgb, var(--accent) 52%, var(--border));
  background: color-mix(in srgb, var(--accent) 3%, var(--bg-elev));
}

.export-preset-card--active {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 7%, var(--bg-elev));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 26%, transparent);
}

.export-preset-card__top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.export-preset-wireframe {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2.5px;
  padding: 4px;
  border-radius: 5px;
  border: 1px solid color-mix(in srgb, var(--accent) 26%, var(--border));
  background: var(--bg);
  box-sizing: border-box;
}

.export-preset-wireframe--portrait {
  width: 23px;
  height: 30px;
}

.export-preset-wireframe--mobile {
  width: 19px;
  height: 30px;
  border-radius: 6px;
  padding: 3px;
}

.export-preset-wireframe--academic {
  width: 23px;
  height: 30px;
  padding: 5px;
}

.export-preset-wireframe--landscape {
  width: 32px;
  height: 23px;
  padding: 3px 4px;
}

.wire-bar {
  display: block;
  height: 2px;
  width: 100%;
  border-radius: 99px;
  background: color-mix(in srgb, var(--text-muted) 38%, transparent);
}

.wire-bar--title {
  height: 3px;
  width: 72%;
  background: var(--accent);
}

.wire-bar--short {
  width: 60%;
}

.export-preset-card__head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.export-preset-card__title {
  display: inline-flex;
  align-items: center;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  line-height: 1.25;
}

.export-preset-card__spec {
  display: inline-flex;
  align-self: flex-start;
  font-size: 9.5px;
  font-weight: 600;
  font-family: var(--font-mono, 'JetBrains Mono', monospace);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 9%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--accent) 18%, transparent);
  border-radius: 999px;
  padding: 0 5px;
  line-height: 1.5;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.export-preset-card__desc {
  margin: 0;
  font-size: 10.5px;
  line-height: 1.35;
  color: var(--text-muted);
}

.setting-row__err {
  font-size: 10.5px;
  color: #ef4444;
  margin: 4px 0 0;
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

.setting-compact-select--wide {
  width: 180px;
}

.setting-compact-select:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 16%, transparent);
}

/* Custom Dimensions & Margins */
.setting-custom-dimensions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 5px;
  padding: 4px 8px;
  background: color-mix(in srgb, var(--bg-hover) 45%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  border-radius: 7px;
  width: fit-content;
  max-width: 100%;
}

.setting-custom-margins {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 5px 8px;
  margin-top: 6px;
  padding: 6px 8px;
  background: color-mix(in srgb, var(--bg-hover) 45%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  border-radius: 7px;
  width: fit-content;
  max-width: 100%;
}

.dim-field {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
}

.dim-label {
  font-size: 10.5px;
  color: var(--text-muted);
  min-width: 22px;
}

.dim-sep {
  font-size: 11px;
  color: var(--text-muted);
}

.dim-unit {
  font-size: 10px;
  color: var(--text-muted);
}

.setting-dim-input {
  width: 56px;
  height: 24px;
  padding: 1px 5px;
  font-size: 11px;
  font-family: var(--font-mono, monospace);
  border: 1px solid color-mix(in srgb, var(--border) 88%, transparent);
  border-radius: 5px;
  background: var(--bg);
  color: var(--text);
  box-sizing: border-box;
  outline: none;
}

.setting-dim-input:focus {
  border-color: var(--accent);
}

/* Slider ctrl */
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
</style>

<style>
:root.narrow-viewport .export-preset-grid {
  grid-template-columns: 1fr;
  gap: 8px;
}

:root.narrow-viewport .export-preset-card {
  padding: 11px 12px;
}

:root.narrow-viewport .setting-compact-select,
:root.narrow-viewport .setting-compact-select--wide {
  width: 100%;
  max-width: 100%;
  min-height: 36px;
}
</style>
