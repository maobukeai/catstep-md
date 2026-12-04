<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import { useI18n } from '../i18n';
import { useSettingsStore } from '../stores/settings';
import { isDarkTheme } from '../lib/themes';

export interface EditorContextInfo {
  hasSelection: boolean;
  selectedText: string;
  isTable: boolean;
  tableInfo?: {
    canDeleteRow: boolean;
    canDeleteCol: boolean;
    align: 'left' | 'center' | 'right' | null;
  };
  linkInfo?: {
    url: string;
    text: string;
  };
  imageInfo?: {
    src: string;
    alt: string;
  };
  mathInfo?: {
    latex: string;
    display: boolean;
  };
  isCodeBlock: boolean;
  codeText?: string;
}

const props = defineProps<{
  visible: boolean;
  x: number;
  y: number;
  contextInfo: EditorContextInfo;
}>();

const emit = defineEmits<{
  (e: 'action', act: string, payload?: any): void;
  (e: 'close'): void;
}>();

const { t } = useI18n();
const settings = useSettingsStore();
const isDark = computed(() => isDarkTheme(settings.theme));

const rootRef = ref<HTMLElement | null>(null);
const activeSubmenu = ref<string | null>(null);
let submenuTimer: number | null = null;

// Measured dimensions for accurate viewport anti-clipping
const measuredWidth = ref(196);
const measuredHeight = ref(420);

// Track submenu positioning (flip left/right or up/down + narrow-screen offset)
const submenuDirections = ref<Record<string, { flipX: boolean; flipY: boolean; shiftX: number }>>({});

const calloutItems = [
  { type: 'NOTE', key: 'ctxMenu.calloutNote', tone: 'note' },
  { type: 'TIP', key: 'ctxMenu.calloutTip', tone: 'tip' },
  { type: 'IMPORTANT', key: 'ctxMenu.calloutImportant', tone: 'important' },
  { type: 'WARNING', key: 'ctxMenu.calloutWarning', tone: 'warning' },
  { type: 'CAUTION', key: 'ctxMenu.calloutCaution', tone: 'caution' },
] as const;

const todayPreview = computed(() => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
});

function measureMenu() {
  const el = rootRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (rect.width > 0) measuredWidth.value = Math.ceil(rect.width);
  if (rect.height > 0) measuredHeight.value = Math.ceil(rect.height);
}

watch(
  () => [props.visible, props.x, props.y, props.contextInfo],
  ([vis]) => {
    if (vis) {
      activeSubmenu.value = null;
      nextTick(() => measureMenu());
    } else {
      activeSubmenu.value = null;
    }
  },
  { flush: 'post' },
);

function openSubmenu(name: string, event?: MouseEvent) {
  if (submenuTimer) {
    clearTimeout(submenuTimer);
    submenuTimer = null;
  }
  activeSubmenu.value = name;

  if (event?.currentTarget) {
    const el = event.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const estWidth = 192;
    const estHeight = name === 'callout' ? 148 : 272;
    const canOpenRight = rect.right + estWidth + 10 <= vw;
    const canOpenLeft = rect.left - estWidth - 10 >= 0;
    const flipX = !canOpenRight && canOpenLeft;
    const flipY = rect.top + estHeight > vh - 10;
    // On very tight / touch viewports where neither left nor right fits cleanly,
    // overlap inward slightly so the submenu stays inside viewport bounds.
    let shiftX = 0;
    if (!canOpenRight && !canOpenLeft) {
      shiftX = Math.max(-rect.left + 8, vw - estWidth - 8 - rect.right);
    }
    submenuDirections.value[name] = { flipX, flipY, shiftX };
  }
}

function scheduleCloseSubmenu() {
  if (submenuTimer) clearTimeout(submenuTimer);
  submenuTimer = window.setTimeout(() => {
    activeSubmenu.value = null;
  }, 150);
}

function cancelCloseSubmenu() {
  if (submenuTimer) {
    clearTimeout(submenuTimer);
    submenuTimer = null;
  }
}

function dispatch(act: string, payload?: any) {
  activeSubmenu.value = null;
  emit('close');
  emit('action', act, payload);
}

function onDocDismiss(e: Event) {
  if (!props.visible) return;
  const target = e.target as HTMLElement | null;
  if (!target?.closest('.editor-ctx-menu')) {
    emit('close');
  }
}

function onMenuContainerClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  if (!target) return;
  if (target === rootRef.value || target.classList.contains('ctx-sep') || target.closest('.ctx-item--disabled')) {
    emit('close');
  }
}

function toggleSubmenu(name: string, event?: MouseEvent) {
  if (activeSubmenu.value === name) {
    activeSubmenu.value = null;
    return;
  }
  openSubmenu(name, event);
}

function clearKeyboardFocus() {
  if (!rootRef.value) return;
  rootRef.value.querySelectorAll('.ctx-item--focused').forEach((el) => el.classList.remove('ctx-item--focused'));
}

function onDocMouseMove() {
  if (!props.visible) return;
  clearKeyboardFocus();
}

function onDocKeyDown(e: KeyboardEvent) {
  if (!props.visible) return;
  if (e.key === 'Escape') {
    if (activeSubmenu.value) {
      e.preventDefault();
      activeSubmenu.value = null;
    } else {
      emit('close');
    }
    return;
  }

  if (['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Enter'].includes(e.key)) {
    const container = activeSubmenu.value
      ? (rootRef.value?.querySelector('.ctx-submenu') as HTMLElement | null)
      : rootRef.value;
    if (!container) return;

    const items = Array.from(container.querySelectorAll(':scope > .ctx-item:not(.ctx-item--disabled)')) as HTMLElement[];
    if (!items.length) return;

    const currentFocused = items.findIndex((el) => el.classList.contains('ctx-item--focused'));

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = currentFocused < items.length - 1 ? currentFocused + 1 : 0;
      items.forEach((el, idx) => el.classList.toggle('ctx-item--focused', idx === next));
      items[next]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = currentFocused > 0 ? currentFocused - 1 : items.length - 1;
      items.forEach((el, idx) => el.classList.toggle('ctx-item--focused', idx === prev));
      items[prev]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowRight') {
      if (currentFocused >= 0 && items[currentFocused]?.classList.contains('ctx-item--has-sub')) {
        e.preventDefault();
        items[currentFocused].dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
        nextTick(() => {
          const sub = rootRef.value?.querySelector('.ctx-submenu') as HTMLElement | null;
          if (sub) {
            const subItems = Array.from(sub.querySelectorAll(':scope > .ctx-item:not(.ctx-item--disabled)')) as HTMLElement[];
            if (subItems[0]) {
              subItems.forEach((el, idx) => el.classList.toggle('ctx-item--focused', idx === 0));
            }
          }
        });
      }
    } else if (e.key === 'ArrowLeft') {
      if (activeSubmenu.value) {
        e.preventDefault();
        activeSubmenu.value = null;
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (currentFocused >= 0 && items[currentFocused]) {
        items[currentFocused].click();
        return;
      }
      const hovered = container.querySelector(':scope > .ctx-item:hover:not(.ctx-item--disabled)') as HTMLElement | null;
      if (hovered) {
        hovered.click();
        return;
      }
      if (activeSubmenu.value && items[0]) {
        items[0].click();
        return;
      }
      emit('close');
    }
  }
}

function onDocScroll() {
  if (!props.visible) return;
  emit('close');
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocDismiss, true);
  document.addEventListener('mousedown', onDocDismiss, true);
  window.addEventListener('keydown', onDocKeyDown, true);
  window.addEventListener('scroll', onDocScroll, true);
  window.addEventListener('blur', onDocScroll);
  window.addEventListener('resize', onDocScroll);
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocDismiss, true);
  document.removeEventListener('mousedown', onDocDismiss, true);
  window.removeEventListener('keydown', onDocKeyDown, true);
  window.removeEventListener('scroll', onDocScroll, true);
  window.removeEventListener('blur', onDocScroll);
  window.removeEventListener('resize', onDocScroll);
  if (submenuTimer) clearTimeout(submenuTimer);
});

// Viewport-aware clamped positioning using measured menu dimensions
const menuStyle = computed(() => {
  const pad = 10;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const menuWidth = Math.min(measuredWidth.value || 196, vw - pad * 2);
  const menuHeight = Math.min(measuredHeight.value || 420, vh - pad * 2);

  let posX = props.x;
  let posY = props.y;

  if (posX + menuWidth > vw - pad) {
    posX = Math.max(pad, Math.min(props.x - menuWidth, vw - menuWidth - pad));
  }
  if (posX < pad) posX = pad;

  if (posY + menuHeight > vh - pad) {
    posY = Math.max(pad, vh - menuHeight - pad);
  }
  if (posY < pad) posY = pad;

  return {
    top: `${Math.round(posY)}px`,
    left: `${Math.round(posX)}px`,
  };
});

function getSubmenuStyle(name: string) {
  const dir = submenuDirections.value[name];
  if (!dir) return {};
  const style: Record<string, string> = {};
  if (dir.flipX) {
    style.right = '100%';
    style.left = 'auto';
    style.marginRight = '3px';
  } else {
    style.left = '100%';
    style.right = 'auto';
    style.marginLeft = dir.shiftX ? `${Math.round(dir.shiftX)}px` : '3px';
  }
  if (dir.flipY) {
    style.bottom = '-4px';
    style.top = 'auto';
  } else {
    style.top = '-4px';
    style.bottom = 'auto';
  }
  return style;
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      class="editor-ctx-backdrop"
      @mousedown.stop="emit('close')"
      @pointerdown.stop="emit('close')"
      @contextmenu.stop.prevent="emit('close')"
    />
    <Transition name="ctx-fade">
      <div
        v-if="visible"
        ref="rootRef"
        class="editor-ctx-menu"
        :class="{ 'is-dark': isDark }"
        :style="menuStyle"
        role="menu"
        tabindex="-1"
        @contextmenu.prevent
        @click="onMenuContainerClick"
        @mousemove="onDocMouseMove"
      >
        <!-- 1. Basic Clipboard Actions -->
        <div
          class="ctx-item"
          :class="{ 'ctx-item--disabled': !contextInfo.hasSelection }"
          @click="contextInfo.hasSelection && dispatch('cut')"
        >
          <span class="ctx-item__label">{{ t('editorCtx.cut') }}</span>
          <span class="ctx-item__kbd">Ctrl+X</span>
        </div>

        <div
          class="ctx-item"
          :class="{ 'ctx-item--disabled': !contextInfo.hasSelection }"
          @click="contextInfo.hasSelection && dispatch('copy')"
        >
          <span class="ctx-item__label">{{ t('editorCtx.copy') }}</span>
          <span class="ctx-item__kbd">Ctrl+C</span>
        </div>

        <!-- Copy As Submenu -->
        <div
          class="ctx-item ctx-item--has-sub"
          :class="{ 'ctx-item--disabled': !contextInfo.hasSelection, 'ctx-item--active': activeSubmenu === 'copyAs' }"
          @click.stop="contextInfo.hasSelection && toggleSubmenu('copyAs', $event)"
          @mouseenter="contextInfo.hasSelection && openSubmenu('copyAs', $event)"
          @mouseleave="scheduleCloseSubmenu"
        >
          <span class="ctx-item__label">{{ t('editorCtx.copyAs') }}</span>
          <span class="ctx-item__arrow">
            <svg viewBox="0 0 6 10" width="6" height="10" aria-hidden="true">
              <path d="M1 1.5L4.5 5L1 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>

          <div
            v-if="activeSubmenu === 'copyAs' && contextInfo.hasSelection"
            class="ctx-submenu"
            :class="{ 'is-dark': isDark }"
            :style="getSubmenuStyle('copyAs')"
            :data-flip-x="submenuDirections['copyAs']?.flipX"
            @mouseenter="cancelCloseSubmenu"
            @mouseleave="scheduleCloseSubmenu"
          >
            <div class="ctx-item" @click="dispatch('copyAsMarkdown')">
              <span class="ctx-item__label">{{ t('editorCtx.copyAsMarkdown') }}</span>
            </div>
            <div class="ctx-item" @click="dispatch('copyAsHtml')">
              <span class="ctx-item__label">{{ t('editorCtx.copyAsHtml') }}</span>
            </div>
            <div class="ctx-item" @click="dispatch('copyAsPlainText')">
              <span class="ctx-item__label">{{ t('editorCtx.copyAsPlainText') }}</span>
            </div>
          </div>
        </div>

        <div class="ctx-item" @click="dispatch('paste')">
          <span class="ctx-item__label">{{ t('editorCtx.paste') }}</span>
          <span class="ctx-item__kbd">Ctrl+V</span>
        </div>

        <div class="ctx-item" @click="dispatch('pasteAsPlainText')">
          <span class="ctx-item__label">{{ t('editorCtx.pasteAsPlainText') }}</span>
          <span class="ctx-item__kbd">Ctrl+Shift+V</span>
        </div>

        <!-- 2. Smart Context-Aware Section -->
        <!-- Case A: Inside Table -->
        <template v-if="contextInfo.isTable">
          <div class="ctx-sep"></div>
          <div
            class="ctx-item ctx-item--has-sub"
            :class="{ 'ctx-item--active': activeSubmenu === 'table' }"
            @click.stop="toggleSubmenu('table', $event)"
            @mouseenter="openSubmenu('table', $event)"
            @mouseleave="scheduleCloseSubmenu"
          >
            <span class="ctx-item__label">{{ t('editorCtx.table') }}</span>
            <span class="ctx-item__arrow">
              <svg viewBox="0 0 6 10" width="6" height="10" aria-hidden="true">
                <path d="M1 1.5L4.5 5L1 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>

            <div
              v-if="activeSubmenu === 'table'"
              class="ctx-submenu"
              :class="{ 'is-dark': isDark }"
              :style="getSubmenuStyle('table')"
              :data-flip-x="submenuDirections['table']?.flipX"
              @mouseenter="cancelCloseSubmenu"
              @mouseleave="scheduleCloseSubmenu"
            >
              <div class="ctx-item" @click="dispatch('tableAction', 'insertRowAbove')">
                <span class="ctx-item__label">{{ t('editorCtx.insertRowAbove') }}</span>
              </div>
              <div class="ctx-item" @click="dispatch('tableAction', 'insertRowBelow')">
                <span class="ctx-item__label">{{ t('editorCtx.insertRowBelow') }}</span>
              </div>
              <div
                class="ctx-item"
                :class="{ 'ctx-item--disabled': contextInfo.tableInfo && !contextInfo.tableInfo.canDeleteRow }"
                @click="dispatch('tableAction', 'deleteRow')"
              >
                <span class="ctx-item__label">{{ t('editorCtx.deleteRow') }}</span>
              </div>
              <div class="ctx-sep"></div>
              <div class="ctx-item" @click="dispatch('tableAction', 'insertColLeft')">
                <span class="ctx-item__label">{{ t('editorCtx.insertColLeft') }}</span>
              </div>
              <div class="ctx-item" @click="dispatch('tableAction', 'insertColRight')">
                <span class="ctx-item__label">{{ t('editorCtx.insertColRight') }}</span>
              </div>
              <div
                class="ctx-item"
                :class="{ 'ctx-item--disabled': contextInfo.tableInfo && !contextInfo.tableInfo.canDeleteCol }"
                @click="dispatch('tableAction', 'deleteCol')"
              >
                <span class="ctx-item__label">{{ t('editorCtx.deleteCol') }}</span>
              </div>
              <div class="ctx-sep"></div>
              <div class="ctx-item" @click="dispatch('tableAction', 'alignLeft')">
                <span class="ctx-item__label">{{ t('editorCtx.alignLeft') }}</span>
                <span v-if="contextInfo.tableInfo?.align === 'left'" class="ctx-item__check">
                  <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                    <path d="M2 6.5L4.5 9L10 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </span>
              </div>
              <div class="ctx-item" @click="dispatch('tableAction', 'alignCenter')">
                <span class="ctx-item__label">{{ t('editorCtx.alignCenter') }}</span>
                <span v-if="contextInfo.tableInfo?.align === 'center'" class="ctx-item__check">
                  <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                    <path d="M2 6.5L4.5 9L10 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </span>
              </div>
              <div class="ctx-item" @click="dispatch('tableAction', 'alignRight')">
                <span class="ctx-item__label">{{ t('editorCtx.alignRight') }}</span>
                <span v-if="contextInfo.tableInfo?.align === 'right'" class="ctx-item__check">
                  <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                    <path d="M2 6.5L4.5 9L10 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </span>
              </div>
              <div class="ctx-sep"></div>
              <div class="ctx-item" @click="dispatch('tableAction', 'openTableEditor')">
                <span class="ctx-item__label">{{ t('editorCtx.openTableEditor') }}</span>
              </div>
              <div class="ctx-item ctx-item--danger" @click="dispatch('tableAction', 'deleteTable')">
                <span class="ctx-item__label">{{ t('editorCtx.deleteTable') }}</span>
              </div>
            </div>
          </div>
        </template>

        <!-- Case B: Link -->
        <template v-if="contextInfo.linkInfo">
          <div class="ctx-sep"></div>
          <div class="ctx-item" @click="dispatch('linkAction', 'openLink')">
            <span class="ctx-item__label">{{ t('editorCtx.openLink') }}</span>
          </div>
          <div class="ctx-item" @click="dispatch('linkAction', 'copyLinkAddress')">
            <span class="ctx-item__label">{{ t('editorCtx.copyLinkAddress') }}</span>
          </div>
          <div class="ctx-item" @click="dispatch('linkAction', 'editLink')">
            <span class="ctx-item__label">{{ t('editorCtx.editLink') }}</span>
          </div>
        </template>

        <!-- Case C: Image -->
        <template v-if="contextInfo.imageInfo">
          <div class="ctx-sep"></div>
          <div class="ctx-item" @click="dispatch('imageAction', 'copyImagePath')">
            <span class="ctx-item__label">{{ t('editorCtx.copyImagePath') }}</span>
          </div>
        </template>

        <!-- Case D: Math Block / Inline Math -->
        <template v-if="contextInfo.mathInfo">
          <div class="ctx-sep"></div>
          <div class="ctx-item" @click="dispatch('mathAction', 'copyLatex')">
            <span class="ctx-item__label">{{ t('editorCtx.copyLatex') }}</span>
          </div>
          <div class="ctx-item" @click="dispatch('mathAction', 'editFormula')">
            <span class="ctx-item__label">{{ t('editorCtx.editFormula') }}</span>
          </div>
        </template>

        <!-- Case E: Code Block -->
        <template v-if="contextInfo.isCodeBlock">
          <div class="ctx-sep"></div>
          <div class="ctx-item" @click="dispatch('codeAction', 'copyCode')">
            <span class="ctx-item__label">{{ t('editorCtx.copyCodeContent') }}</span>
          </div>
        </template>

        <!-- Case F: Selected Text (Catstep AI + Case transformation) -->
        <template v-if="contextInfo.hasSelection">
          <div class="ctx-sep"></div>
          <div
            class="ctx-item ctx-item--has-sub ctx-item--accent"
            :class="{ 'ctx-item--active': activeSubmenu === 'ai' }"
            @click.stop="toggleSubmenu('ai', $event)"
            @mouseenter="openSubmenu('ai', $event)"
            @mouseleave="scheduleCloseSubmenu"
          >
            <span class="ctx-item__label">{{ t('editorCtx.aiAssistant') }}</span>
            <span class="ctx-item__arrow">
              <svg viewBox="0 0 6 10" width="6" height="10" aria-hidden="true">
                <path d="M1 1.5L4.5 5L1 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>

            <div
              v-if="activeSubmenu === 'ai'"
              class="ctx-submenu"
              :class="{ 'is-dark': isDark }"
              :style="getSubmenuStyle('ai')"
              :data-flip-x="submenuDirections['ai']?.flipX"
              @mouseenter="cancelCloseSubmenu"
              @mouseleave="scheduleCloseSubmenu"
            >
              <div class="ctx-item" @click="dispatch('aiAction', 'catstepPolish')">
                <span class="ctx-item__label">{{ t('editorCtx.aiPolish') }}</span>
              </div>
              <div class="ctx-item" @click="dispatch('aiAction', 'catstepExpand')">
                <span class="ctx-item__label">{{ t('editorCtx.aiExpand') }}</span>
              </div>
              <div class="ctx-item" @click="dispatch('aiAction', 'catstepFix')">
                <span class="ctx-item__label">{{ t('editorCtx.aiFix') }}</span>
              </div>
              <div class="ctx-item" @click="dispatch('aiAction', 'catstepDeAI')">
                <span class="ctx-item__label">{{ t('editorCtx.aiDeAI') }}</span>
              </div>
            </div>
          </div>

          <div
            class="ctx-item ctx-item--has-sub"
            :class="{ 'ctx-item--active': activeSubmenu === 'case' }"
            @click.stop="toggleSubmenu('case', $event)"
            @mouseenter="openSubmenu('case', $event)"
            @mouseleave="scheduleCloseSubmenu"
          >
            <span class="ctx-item__label">{{ t('editorCtx.transformCase') }}</span>
            <span class="ctx-item__arrow">
              <svg viewBox="0 0 6 10" width="6" height="10" aria-hidden="true">
                <path d="M1 1.5L4.5 5L1 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>

            <div
              v-if="activeSubmenu === 'case'"
              class="ctx-submenu"
              :class="{ 'is-dark': isDark }"
              :style="getSubmenuStyle('case')"
              :data-flip-x="submenuDirections['case']?.flipX"
              @mouseenter="cancelCloseSubmenu"
              @mouseleave="scheduleCloseSubmenu"
            >
              <div class="ctx-item" @click="dispatch('caseAction', 'uppercase')">
                <span class="ctx-item__label">{{ t('editorCtx.uppercase') }}</span>
              </div>
              <div class="ctx-item" @click="dispatch('caseAction', 'lowercase')">
                <span class="ctx-item__label">{{ t('editorCtx.lowercase') }}</span>
              </div>
              <div class="ctx-item" @click="dispatch('caseAction', 'titleCase')">
                <span class="ctx-item__label">{{ t('editorCtx.titleCase') }}</span>
              </div>
            </div>
          </div>
        </template>

        <!-- 3. Quick Markdown Craft Actions -->
        <div class="ctx-sep"></div>

        <div class="ctx-item" @click="dispatch('formatAction', 'highlight')">
          <span class="ctx-item__leading ctx-item__icon" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9.8 2.8l3.4 3.4-6.4 6.4H3.4V9.2z" />
              <line x1="2.5" y1="14" x2="13.5" y2="14" />
            </svg>
          </span>
          <span class="ctx-item__label">{{ t('ctxMenu.highlight') }}</span>
          <span class="ctx-item__kbd">==</span>
        </div>

        <!-- Callout Submenu (Note / Tip / Important / Warning / Caution) -->
        <div
          class="ctx-item ctx-item--has-sub"
          :class="{ 'ctx-item--active': activeSubmenu === 'callout' }"
          @click.stop="toggleSubmenu('callout', $event)"
          @mouseenter="openSubmenu('callout', $event)"
          @mouseleave="scheduleCloseSubmenu"
        >
          <span class="ctx-item__leading ctx-item__icon" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="8" cy="8" r="6" />
              <line x1="8" y1="5.2" x2="8" y2="8.4" />
              <circle cx="8" cy="10.8" r="0.6" fill="currentColor" stroke="none" />
            </svg>
          </span>
          <span class="ctx-item__label">{{ t('ctxMenu.calloutSub') }}</span>
          <span class="ctx-item__arrow">
            <svg viewBox="0 0 6 10" width="6" height="10" aria-hidden="true">
              <path d="M1 1.5L4.5 5L1 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>

          <div
            v-if="activeSubmenu === 'callout'"
            class="ctx-submenu"
            :class="{ 'is-dark': isDark }"
            :style="getSubmenuStyle('callout')"
            :data-flip-x="submenuDirections['callout']?.flipX"
            @mouseenter="cancelCloseSubmenu"
            @mouseleave="scheduleCloseSubmenu"
          >
            <div
              v-for="item in calloutItems"
              :key="item.type"
              class="ctx-item"
              @click="dispatch('calloutAction', item.type)"
            >
              <span class="ctx-callout-dot" :class="`ctx-callout-dot--${item.tone}`" aria-hidden="true" />
              <span class="ctx-item__label">{{ t(item.key) }}</span>
              <span class="ctx-item__kbd">[!{{ item.type }}]</span>
            </div>
          </div>
        </div>

        <div class="ctx-item" @click="dispatch('cjkSpacing')">
          <span class="ctx-item__leading ctx-item__icon" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <line x1="2.5" y1="4" x2="13.5" y2="4" />
              <line x1="2.5" y1="8" x2="13.5" y2="8" />
              <line x1="2.5" y1="12" x2="9.5" y2="12" />
            </svg>
          </span>
          <span class="ctx-item__label">{{ t('ctxMenu.cjkSpace') }}</span>
        </div>

        <div class="ctx-item" @click="dispatch('insertAction', 'todayDate')">
          <span class="ctx-item__leading ctx-item__icon" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="3" width="12" height="11" rx="2" />
              <line x1="5" y1="1.5" x2="5" y2="4" />
              <line x1="11" y1="1.5" x2="11" y2="4" />
              <line x1="2" y1="6.5" x2="14" y2="6.5" />
            </svg>
          </span>
          <span class="ctx-item__label">{{ t('ctxMenu.insertDate') }}</span>
          <span class="ctx-item__kbd">{{ todayPreview }}</span>
        </div>

        <!-- 4. Insert / Format / Paragraph Submenus -->
        <div class="ctx-sep"></div>

        <!-- Insert Submenu -->
        <div
          class="ctx-item ctx-item--has-sub"
          :class="{ 'ctx-item--active': activeSubmenu === 'insert' }"
          @click.stop="toggleSubmenu('insert', $event)"
          @mouseenter="openSubmenu('insert', $event)"
          @mouseleave="scheduleCloseSubmenu"
        >
          <span class="ctx-item__label">{{ t('editorCtx.insert') }}</span>
          <span class="ctx-item__arrow">
            <svg viewBox="0 0 6 10" width="6" height="10" aria-hidden="true">
              <path d="M1 1.5L4.5 5L1 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>

          <div
            v-if="activeSubmenu === 'insert'"
            class="ctx-submenu"
            :class="{ 'is-dark': isDark }"
            :style="getSubmenuStyle('insert')"
            :data-flip-x="submenuDirections['insert']?.flipX"
            @mouseenter="cancelCloseSubmenu"
            @mouseleave="scheduleCloseSubmenu"
          >
            <div class="ctx-item" @click="dispatch('insertAction', 'table')">
              <span class="ctx-item__label">{{ t('editorCtx.insertTable') }}</span>
              <span class="ctx-item__kbd">Ctrl+T</span>
            </div>
            <div class="ctx-item" @click="dispatch('insertAction', 'codeBlock')">
              <span class="ctx-item__label">{{ t('editorCtx.insertCodeBlock') }}</span>
              <span class="ctx-item__kbd">Ctrl+Shift+K</span>
            </div>
            <div class="ctx-item" @click="dispatch('insertAction', 'mathBlock')">
              <span class="ctx-item__label">{{ t('editorCtx.insertMathBlock') }}</span>
              <span class="ctx-item__kbd">Ctrl+Shift+M</span>
            </div>
            <div class="ctx-item" @click="dispatch('insertAction', 'quote')">
              <span class="ctx-item__label">{{ t('editorCtx.insertQuote') }}</span>
              <span class="ctx-item__kbd">Ctrl+Shift+Q</span>
            </div>
            <div class="ctx-item" @click="dispatch('insertAction', 'link')">
              <span class="ctx-item__label">{{ t('editorCtx.insertLink') }}</span>
              <span class="ctx-item__kbd">Ctrl+K</span>
            </div>
            <div class="ctx-item" @click="dispatch('insertAction', 'image')">
              <span class="ctx-item__label">{{ t('editorCtx.insertImage') }}</span>
              <span class="ctx-item__kbd">Ctrl+Shift+I</span>
            </div>
            <div class="ctx-item" @click="dispatch('insertAction', 'imageUrl')">
              <span class="ctx-item__label">{{ t('editorCtx.insertImageUrl') }}</span>
            </div>
            <div class="ctx-item" @click="dispatch('insertAction', 'hr')">
              <span class="ctx-item__label">{{ t('editorCtx.insertHorizontalLine') }}</span>
              <span class="ctx-item__kbd">---</span>
            </div>
            <div class="ctx-item" @click="dispatch('insertAction', 'todayDate')">
              <span class="ctx-item__label">{{ t('ctxMenu.insertDate') }}</span>
              <span class="ctx-item__kbd">{{ todayPreview }}</span>
            </div>
            <div class="ctx-sep"></div>
            <div class="ctx-item" @click="dispatch('insertAction', 'bulletList')">
              <span class="ctx-item__label">{{ t('editorCtx.insertBulletList') }}</span>
              <span class="ctx-item__kbd">Ctrl+Shift+]</span>
            </div>
            <div class="ctx-item" @click="dispatch('insertAction', 'orderedList')">
              <span class="ctx-item__label">{{ t('editorCtx.insertNumberedList') }}</span>
              <span class="ctx-item__kbd">Ctrl+Shift+[</span>
            </div>
            <div class="ctx-item" @click="dispatch('insertAction', 'taskList')">
              <span class="ctx-item__label">{{ t('editorCtx.insertTaskList') }}</span>
              <span class="ctx-item__kbd">Ctrl+Shift+X</span>
            </div>
          </div>
        </div>

        <!-- Format Submenu -->
        <div
          class="ctx-item ctx-item--has-sub"
          :class="{ 'ctx-item--active': activeSubmenu === 'format' }"
          @click.stop="toggleSubmenu('format', $event)"
          @mouseenter="openSubmenu('format', $event)"
          @mouseleave="scheduleCloseSubmenu"
        >
          <span class="ctx-item__label">{{ t('editorCtx.format') }}</span>
          <span class="ctx-item__arrow">
            <svg viewBox="0 0 6 10" width="6" height="10" aria-hidden="true">
              <path d="M1 1.5L4.5 5L1 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>

          <div
            v-if="activeSubmenu === 'format'"
            class="ctx-submenu"
            :class="{ 'is-dark': isDark }"
            :style="getSubmenuStyle('format')"
            :data-flip-x="submenuDirections['format']?.flipX"
            @mouseenter="cancelCloseSubmenu"
            @mouseleave="scheduleCloseSubmenu"
          >
            <div class="ctx-item" @click="dispatch('formatAction', 'bold')">
              <span class="ctx-item__label"><b>{{ t('editorCtx.bold') }}</b></span>
              <span class="ctx-item__kbd">Ctrl+B</span>
            </div>
            <div class="ctx-item" @click="dispatch('formatAction', 'italic')">
              <span class="ctx-item__label"><i>{{ t('editorCtx.italic') }}</i></span>
              <span class="ctx-item__kbd">Ctrl+I</span>
            </div>
            <div class="ctx-item" @click="dispatch('formatAction', 'underline')">
              <span class="ctx-item__label"><u>{{ t('editorCtx.underline') }}</u></span>
              <span class="ctx-item__kbd">Ctrl+U</span>
            </div>
            <div class="ctx-item" @click="dispatch('formatAction', 'strikethrough')">
              <span class="ctx-item__label"><s>{{ t('editorCtx.strikethrough') }}</s></span>
              <span class="ctx-item__kbd">Alt+Shift+5</span>
            </div>
            <div class="ctx-item" @click="dispatch('formatAction', 'inlineCode')">
              <span class="ctx-item__label"><code>{{ t('editorCtx.inlineCode') }}</code></span>
              <span class="ctx-item__kbd">Ctrl+Shift+`</span>
            </div>
            <div class="ctx-item" @click="dispatch('formatAction', 'inlineMath')">
              <span class="ctx-item__label">{{ t('editorCtx.inlineMath') }}</span>
              <span class="ctx-item__kbd">Ctrl+Shift+E</span>
            </div>
            <div class="ctx-item" @click="dispatch('formatAction', 'highlight')">
              <span class="ctx-item__label">{{ t('ctxMenu.highlight') }}</span>
              <span class="ctx-item__kbd">==</span>
            </div>
            <div class="ctx-sep"></div>
            <div class="ctx-item" @click="dispatch('cjkSpacing')">
              <span class="ctx-item__label">{{ t('ctxMenu.cjkSpace') }}</span>
            </div>
            <div class="ctx-item" @click="dispatch('formatAction', 'clearFormat')">
              <span class="ctx-item__label">{{ t('editorCtx.clearFormat') }}</span>
              <span class="ctx-item__kbd">Ctrl+\</span>
            </div>
          </div>
        </div>

        <!-- Paragraph Submenu -->
        <div
          class="ctx-item ctx-item--has-sub"
          :class="{ 'ctx-item--active': activeSubmenu === 'paragraph' }"
          @click.stop="toggleSubmenu('paragraph', $event)"
          @mouseenter="openSubmenu('paragraph', $event)"
          @mouseleave="scheduleCloseSubmenu"
        >
          <span class="ctx-item__label">{{ t('editorCtx.paragraph') }}</span>
          <span class="ctx-item__arrow">
            <svg viewBox="0 0 6 10" width="6" height="10" aria-hidden="true">
              <path d="M1 1.5L4.5 5L1 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>

          <div
            v-if="activeSubmenu === 'paragraph'"
            class="ctx-submenu"
            :class="{ 'is-dark': isDark }"
            :style="getSubmenuStyle('paragraph')"
            :data-flip-x="submenuDirections['paragraph']?.flipX"
            @mouseenter="cancelCloseSubmenu"
            @mouseleave="scheduleCloseSubmenu"
          >
            <div class="ctx-item" @click="dispatch('paragraphAction', 'h1')">
              <span class="ctx-item__label">{{ t('editorCtx.heading1') }}</span>
              <span class="ctx-item__kbd">Ctrl+1</span>
            </div>
            <div class="ctx-item" @click="dispatch('paragraphAction', 'h2')">
              <span class="ctx-item__label">{{ t('editorCtx.heading2') }}</span>
              <span class="ctx-item__kbd">Ctrl+2</span>
            </div>
            <div class="ctx-item" @click="dispatch('paragraphAction', 'h3')">
              <span class="ctx-item__label">{{ t('editorCtx.heading3') }}</span>
              <span class="ctx-item__kbd">Ctrl+3</span>
            </div>
            <div class="ctx-item" @click="dispatch('paragraphAction', 'h4')">
              <span class="ctx-item__label">{{ t('editorCtx.heading4') }}</span>
              <span class="ctx-item__kbd">Ctrl+4</span>
            </div>
            <div class="ctx-item" @click="dispatch('paragraphAction', 'h5')">
              <span class="ctx-item__label">{{ t('editorCtx.heading5') }}</span>
              <span class="ctx-item__kbd">Ctrl+5</span>
            </div>
            <div class="ctx-item" @click="dispatch('paragraphAction', 'h6')">
              <span class="ctx-item__label">{{ t('editorCtx.heading6') }}</span>
              <span class="ctx-item__kbd">Ctrl+6</span>
            </div>
            <div class="ctx-sep"></div>
            <div class="ctx-item" @click="dispatch('paragraphAction', 'paragraph')">
              <span class="ctx-item__label">{{ t('editorCtx.normalParagraph') }}</span>
              <span class="ctx-item__kbd">Ctrl+0</span>
            </div>
            <div class="ctx-sep"></div>
            <div class="ctx-item" @click="dispatch('paragraphAction', 'headingUp')">
              <span class="ctx-item__label">{{ t('editorCtx.promoteHeading') }}</span>
              <span class="ctx-item__kbd">Alt+Shift+←</span>
            </div>
            <div class="ctx-item" @click="dispatch('paragraphAction', 'headingDown')">
              <span class="ctx-item__label">{{ t('editorCtx.demoteHeading') }}</span>
              <span class="ctx-item__kbd">Alt+Shift+→</span>
            </div>
          </div>
        </div>

        <!-- 5. Select & Find -->
        <div class="ctx-sep"></div>

        <div
          class="ctx-item ctx-item--has-sub"
          :class="{ 'ctx-item--active': activeSubmenu === 'select' }"
          @click.stop="toggleSubmenu('select', $event)"
          @mouseenter="openSubmenu('select', $event)"
          @mouseleave="scheduleCloseSubmenu"
        >
          <span class="ctx-item__label">{{ t('editorCtx.select') }}</span>
          <span class="ctx-item__arrow">
            <svg viewBox="0 0 6 10" width="6" height="10" aria-hidden="true">
              <path d="M1 1.5L4.5 5L1 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>

          <div
            v-if="activeSubmenu === 'select'"
            class="ctx-submenu"
            :class="{ 'is-dark': isDark }"
            :style="getSubmenuStyle('select')"
            :data-flip-x="submenuDirections['select']?.flipX"
            @mouseenter="cancelCloseSubmenu"
            @mouseleave="scheduleCloseSubmenu"
          >
            <div class="ctx-item" @click="dispatch('selectAction', 'word')">
              <span class="ctx-item__label">{{ t('editorCtx.selectWord') }}</span>
            </div>
            <div class="ctx-item" @click="dispatch('selectAction', 'line')">
              <span class="ctx-item__label">{{ t('editorCtx.selectLine') }}</span>
            </div>
            <div class="ctx-item" @click="dispatch('selectAction', 'paragraph')">
              <span class="ctx-item__label">{{ t('editorCtx.selectParagraph') }}</span>
            </div>
          </div>
        </div>

        <div class="ctx-item" @click="dispatch('selectAll')">
          <span class="ctx-item__label">{{ t('editorCtx.selectAll') }}</span>
          <span class="ctx-item__kbd">Ctrl+A</span>
        </div>

        <div class="ctx-sep"></div>

        <div class="ctx-item" @click="dispatch('find')">
          <span class="ctx-item__label">{{ t('editorCtx.findAndReplace') }}</span>
          <span class="ctx-item__kbd">Ctrl+F</span>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.editor-ctx-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9998;
  background: transparent;
  pointer-events: auto;
}

.editor-ctx-menu,
.ctx-submenu {
  position: fixed;
  z-index: 9999;
  width: 196px;
  max-width: calc(100vw - 20px);
  background: color-mix(in srgb, var(--bg-elev, #ffffff) 96%, transparent);
  backdrop-filter: blur(14px) saturate(140%);
  -webkit-backdrop-filter: blur(14px) saturate(140%);
  border: 1px solid var(--border, rgba(0, 0, 0, 0.12));
  border-radius: 8px;
  padding: 4px;
  box-shadow:
    0 8px 24px rgba(15, 23, 42, 0.14),
    0 1px 4px rgba(15, 23, 42, 0.06);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 12px;
  user-select: none;
  outline: none;
}

.ctx-submenu {
  position: absolute;
  z-index: 10000;
  width: 192px;
}

/* Mouse Safe-Path Bridge for Submenus */
.ctx-submenu::before {
  content: '';
  position: absolute;
  top: -4px;
  bottom: -4px;
  width: 14px;
  left: -10px;
  pointer-events: auto;
}
.ctx-submenu[data-flip-x='true']::before {
  left: auto;
  right: -10px;
}

.editor-ctx-menu.is-dark,
.ctx-submenu.is-dark {
  background: color-mix(in srgb, var(--bg-elev, #1e2028) 96%, transparent);
  border-color: rgba(255, 255, 255, 0.1);
  box-shadow:
    0 10px 28px rgba(0, 0, 0, 0.45),
    0 2px 6px rgba(0, 0, 0, 0.25);
}

.ctx-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  min-height: 26px;
  padding: 3px 8px;
  border-radius: 5px;
  color: var(--text, #1f2937);
  cursor: pointer;
  font-size: 12px;
  line-height: 1.25;
  font-weight: 450;
  box-sizing: border-box;
  transition: background-color 0.1s ease, color 0.1s ease;
}

.ctx-item:hover,
.ctx-item--active,
.ctx-item--focused {
  background: color-mix(in srgb, var(--accent) 11%, transparent);
  color: var(--text, #0f172a);
}

.editor-ctx-menu.is-dark .ctx-item,
.ctx-submenu.is-dark .ctx-item {
  color: var(--text, #e5e7eb);
}

.editor-ctx-menu.is-dark .ctx-item:hover,
.editor-ctx-menu.is-dark .ctx-item--active,
.editor-ctx-menu.is-dark .ctx-item--focused,
.ctx-submenu.is-dark .ctx-item:hover,
.ctx-submenu.is-dark .ctx-item--active,
.ctx-submenu.is-dark .ctx-item--focused {
  background: color-mix(in srgb, var(--accent) 18%, rgba(255, 255, 255, 0.05));
  color: #ffffff;
}

.ctx-item--accent {
  color: var(--accent, #2563eb);
  font-weight: 500;
}

.ctx-item--disabled {
  opacity: 0.38;
  cursor: default;
  pointer-events: none;
}

.ctx-item--danger {
  color: var(--danger, #e53e3e);
}

.ctx-item--danger:hover,
.ctx-item--danger.ctx-item--focused {
  background: rgba(229, 62, 62, 0.12);
  color: var(--danger, #dc2626);
}

.ctx-item__leading {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.ctx-item__icon {
  width: 14px;
  height: 14px;
  color: var(--text-muted, #64748b);
  opacity: 0.85;
}

.ctx-item:hover .ctx-item__icon,
.ctx-item--active .ctx-item__icon,
.ctx-item--focused .ctx-item__icon {
  color: currentColor;
  opacity: 1;
}

.ctx-callout-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
}
.ctx-callout-dot--note { background: var(--callout-note, #3b82f6); }
.ctx-callout-dot--tip { background: var(--callout-tip, #10b981); }
.ctx-callout-dot--important { background: var(--callout-important, #8b5cf6); }
.ctx-callout-dot--warning { background: var(--callout-warning, #f59e0b); }
.ctx-callout-dot--caution { background: var(--callout-caution, #ef4444); }

.ctx-item__label {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ctx-item__kbd {
  font-size: 11px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-variant-numeric: tabular-nums;
  color: var(--text-faint, var(--text-muted, #64748b));
  opacity: 0.72;
  letter-spacing: 0.1px;
  margin-left: auto;
  padding-left: 8px;
  flex-shrink: 0;
  user-select: none;
  transition: opacity 0.08s ease;
}

.ctx-item:hover .ctx-item__kbd,
.ctx-item--active .ctx-item__kbd,
.ctx-item--focused .ctx-item__kbd {
  opacity: 0.9;
}

.ctx-item__arrow {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted, #64748b);
  opacity: 0.55;
  margin-left: auto;
  padding-left: 6px;
  flex-shrink: 0;
  transition: opacity 0.08s ease;
}

.ctx-item:hover .ctx-item__arrow,
.ctx-item--active .ctx-item__arrow,
.ctx-item--focused .ctx-item__arrow {
  opacity: 0.9;
}

.ctx-item__check {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--accent, #2563eb);
  margin-left: auto;
  padding-left: 6px;
  flex-shrink: 0;
}

.ctx-sep {
  height: 1px;
  background: color-mix(in srgb, var(--border, rgba(0, 0, 0, 0.07)) 85%, transparent);
  margin: 3px 4px;
}

.editor-ctx-menu.is-dark .ctx-sep,
.ctx-submenu.is-dark .ctx-sep {
  background: rgba(255, 255, 255, 0.08);
}

/* Touch / Coarse pointer friendly tap target height */
@media (pointer: coarse) {
  .ctx-item {
    height: auto;
    min-height: 34px;
    padding: 6px 10px;
  }
}

/* Transitions */
.ctx-fade-enter-active {
  transition:
    opacity 0.14s ease-out,
    transform 0.18s var(--ease-spring, cubic-bezier(0.34, 1.38, 0.64, 1));
}
.ctx-fade-leave-active {
  transition: opacity 0.09s ease-in, transform 0.09s ease-in;
}
.ctx-fade-enter-from {
  opacity: 0;
  transform: scale(0.95) translateY(-4px);
}
.ctx-fade-leave-to {
  opacity: 0;
  transform: scale(0.97) translateY(-2px);
}
</style>
