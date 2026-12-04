<script setup lang="ts">
/**
 * The quick-capture box — a whole window, but only just.
 *
 * Opened by the global hotkey (registered in Rust, see `quick_capture.rs`).
 * Type, optionally toggle one-tap `#tag` chips, press Enter, and it's filed
 * straight into Inbox. Esc discards.
 *
 * It runs as its own Vue root (`main.ts` branches on `?quickCapture=1`) in a
 * second webview, so it shares localStorage with the main window — which is
 * how it knows the theme and the language without any IPC.
 */
import { computed, nextTick, onMounted, onBeforeUnmount, ref } from 'vue';
import { quickCaptureClose, quickCaptureWrite } from '../lib/commands';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { useI18n } from '../i18n';
import { useSettingsStore } from '../stores/settings';
import { useWorkspaceStore } from '../stores/workspace';

const { t } = useI18n();
const settings = useSettingsStore();
const workspace = useWorkspaceStore();

const QUICK_TAGS = ['#inbox', '#idea', '#todo', '#reading'] as const;

const text = ref('');
const box = ref<HTMLTextAreaElement | null>(null);
const error = ref('');
const saving = ref(false);
// A ref rather than a plain `let`: `<script setup>` exposes a bare `let` to
// the template as its literal type, so the composition handlers could not
// assign to it.
const composing = ref(false);
let unlistenReset: UnlistenFn | null = null;

const folderName = computed(() => {
  const f = workspace.currentFolder;
  if (!f) return '';
  return f.split(/[\\/]/).filter(Boolean).pop() ?? f;
});

const charCount = computed(() => Array.from(text.value.trim()).length);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasTag(tag: string): boolean {
  const re = new RegExp(`(^|\\s)${escapeRegExp(tag)}(?=\\s|$)`);
  return re.test(text.value);
}

function toggleTag(tag: string) {
  if (hasTag(tag)) {
    const re = new RegExp(`(^|[ \\t]*)${escapeRegExp(tag)}(?=[ \\t\\r\\n]|$)`, 'g');
    text.value = text.value
      .replace(re, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/^[ \t]+|[ \t]+$/gm, (m) => (m.length ? '' : m));
  } else {
    const cur = text.value;
    if (!cur) {
      text.value = `${tag} `;
    } else if (/\s$/.test(cur)) {
      text.value = `${cur}${tag} `;
    } else {
      text.value = `${cur} ${tag} `;
    }
  }
  focusBox(true);
}

function focusBox(moveCursorToEnd = false) {
  void nextTick(() => {
    const el = box.value;
    if (!el) return;
    el.focus();
    if (moveCursorToEnd) {
      const len = el.value.length;
      el.setSelectionRange(len, len);
    }
  });
}

async function close() {
  text.value = '';
  error.value = '';
  try {
    await quickCaptureClose();
  } catch {
    /* the window is going away either way */
  }
}

async function save() {
  if (saving.value) return;
  const content = text.value.trim();
  if (!content) {
    void close();
    return;
  }
  saving.value = true;
  error.value = '';
  try {
    await quickCaptureWrite({ content });
    text.value = '';
    await close();
  } catch (e) {
    // Staying open with the text intact is the only acceptable failure: the
    // note exists nowhere else, and the window closing would destroy it.
    error.value = String(e);
  } finally {
    saving.value = false;
  }
}

/**
 * Enter saves, Shift+Enter is a newline.
 *
 * The `isComposing` guard is not optional: committing an IME candidate is an
 * Enter press, so without it every pinyin/kana confirmation would file the
 * half-typed note and close the window.
 */
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault();
    void close();
    return;
  }
  if (e.key !== 'Enter') return;
  if (composing.value || e.isComposing || e.keyCode === 229) return;
  if (e.shiftKey) return;
  e.preventDefault();
  void save();
}

onMounted(async () => {
  document.documentElement.setAttribute(
    'data-theme',
    settings.theme === 'light' ? 'light' : settings.theme,
  );
  focusBox();
  try {
    // Reopening the box must not present the last capture's leftovers.
    unlistenReset = await listen('solomd://quick-capture-reset', () => {
      text.value = '';
      error.value = '';
      focusBox();
    });
  } catch {}
});

onBeforeUnmount(() => {
  unlistenReset?.();
});
</script>

<template>
  <div class="qc" @keydown="onKeydown">
    <textarea
      ref="box"
      v-model="text"
      class="qc__input"
      :placeholder="t('quickCapture.placeholder')"
      rows="3"
      @compositionstart="composing = true"
      @compositionend="composing = false"
    ></textarea>

    <!-- Quick #tag toggle chips & live char counter -->
    <div class="qc__tags-row">
      <div class="qc__tags-group" role="group" :aria-label="t('capturePro.quickTags')">
        <span class="qc__tags-label">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
          </svg>
          <span>{{ t('capturePro.quickTags') }}</span>
        </span>
        <button
          v-for="tag in QUICK_TAGS"
          :key="tag"
          type="button"
          class="qc__tag-chip"
          :class="{ 'qc__tag-chip--active': hasTag(tag) }"
          :aria-pressed="hasTag(tag)"
          @mousedown.prevent
          @click="toggleTag(tag)"
        >
          {{ tag }}
        </button>
      </div>

      <span class="qc__chars" :class="{ 'qc__chars--has-text': charCount > 0 }">
        {{ t('capturePro.charsCount', { n: charCount }) }}
      </span>
    </div>

    <div class="qc__bar">
      <span v-if="error" class="qc__error">{{ error }}</span>
      <span v-else-if="!workspace.currentFolder" class="qc__error">
        {{ t('quickCapture.noWorkspace') }}
      </span>
      <span v-else class="qc__dest">
        <span class="qc__dest-dot" aria-hidden="true" />
        {{ t('quickCapture.destination', { folder: folderName }) }}
      </span>
      <span class="qc__keys">{{ t('capturePro.hintSave') }}</span>
    </div>
  </div>
</template>

<style scoped>
.qc {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100vh;
  box-sizing: border-box;
  padding: 10px 14px 9px;
  background: var(--bg, #ffffff);
  border: 1px solid var(--border, #e9e9e7);
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16);
  color: var(--text);
  font-family: var(--font-ui, system-ui, sans-serif);
  overflow: hidden;
}

.qc__input {
  flex: 1;
  width: 100%;
  min-height: 52px;
  resize: none;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 14.5px;
  line-height: 1.55;
  font-family: inherit;
}

.qc__input::placeholder {
  color: var(--text-faint, #b4b4b4);
}

.qc__tags-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 5px 0 7px;
}

.qc__tags-group {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}

.qc__tags-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #787774);
  margin-right: 2px;
  white-space: nowrap;
}

.qc__tags-label svg {
  color: var(--text-muted, #787774);
}

.qc__tag-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border, #e9e9e7);
  background: var(--bg-elev, #f7f6f3);
  color: var(--text-muted, #787774);
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  user-select: none;
  transition:
    background 120ms ease,
    border-color 120ms ease,
    color 120ms ease;
}

.qc__tag-chip:hover:not(.qc__tag-chip--active) {
  color: var(--text);
  background: var(--bg-hover, color-mix(in srgb, var(--text) 6%, var(--bg-elev)));
}

.qc__tag-chip--active {
  background: var(--accent-soft, color-mix(in srgb, var(--accent, #0366d6) 10%, var(--bg)));
  border-color: color-mix(in srgb, var(--accent, #0366d6) 40%, var(--border));
  color: var(--accent, #0366d6);
  font-weight: 600;
}

.qc__chars {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: var(--text-faint, var(--text-muted));
  transition: color 120ms ease;
}

.qc__chars--has-text {
  color: var(--text-muted);
}

.qc__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 7px;
  border-top: 1px solid var(--border, #e9e9e7);
  font-size: 11px;
  color: var(--text-muted, #787774);
}

.qc__error {
  color: var(--danger, #d64545);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.qc__dest {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.qc__dest-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--accent, #0366d6);
  flex-shrink: 0;
}

.qc__keys {
  flex-shrink: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.78;
}

@media (prefers-reduced-motion: reduce) {
  .qc__tag-chip,
  .qc__chars {
    transition-duration: 0.01ms !important;
  }
}
</style>

<style>
/* Unscoped dark-theme & narrow-viewport overrides for QuickCapture */
:root[data-theme="dark"] .qc {
  border-color: var(--border, #34322d);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
}

:root.narrow-viewport .qc {
  padding: 12px;
  border-radius: 0;
}

:root.narrow-viewport .qc .qc__tag-chip {
  min-height: 30px;
  padding: 0 10px;
  font-size: 12px;
}

:root.narrow-viewport .qc .qc__bar {
  flex-wrap: wrap;
  gap: 6px;
}
</style>
