<script setup lang="ts">
/**
 * MobileFindBar.vue
 *
 * Floating find & replace bar docked below the top toolbar on mobile devices.
 * Provides fast in-note search, case sensitivity toggle, match counter,
 * prev/next navigation, expandable single/all replace row, and one-tap jump
 * to vault-wide search.
 */
import { ref, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';
import Icon from './Icons.vue';
import { useI18n } from '../i18n';

const props = defineProps<{
  initialQuery?: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const { t } = useI18n();

const query = ref(props.initialQuery || '');
const replaceText = ref('');
const replaceOpen = ref(false);
const caseSensitive = ref(false);
const inputRef = ref<HTMLInputElement | null>(null);
const replaceInputRef = ref<HTMLInputElement | null>(null);

const stats = ref<{
  total: number;
  index: number;
}>({
  total: 0,
  index: 0,
});

function onStatsReceived(e: Event) {
  const detail = (e as CustomEvent).detail;
  if (!detail) return;
  stats.value = {
    total: detail.total ?? 0,
    index: detail.index ?? 0,
  };
}

function dispatchSearch() {
  window.dispatchEvent(
    new CustomEvent('solomd:mobile-find-action', {
      detail: {
        action: 'search',
        query: query.value,
        caseSensitive: caseSensitive.value,
      },
    }),
  );
}

watch([query, caseSensitive], dispatchSearch, { flush: 'sync' });

function onNext() {
  if (stats.value.total === 0) return;
  window.dispatchEvent(
    new CustomEvent('solomd:mobile-find-action', {
      detail: {
        action: 'next',
        query: query.value,
        caseSensitive: caseSensitive.value,
      },
    }),
  );
}

function onPrev() {
  if (stats.value.total === 0) return;
  window.dispatchEvent(
    new CustomEvent('solomd:mobile-find-action', {
      detail: {
        action: 'prev',
        query: query.value,
        caseSensitive: caseSensitive.value,
      },
    }),
  );
}

function onReplace() {
  if (!query.value || stats.value.total === 0) return;
  window.dispatchEvent(
    new CustomEvent('solomd:mobile-find-action', {
      detail: {
        action: 'replace',
        query: query.value,
        replace: replaceText.value,
        caseSensitive: caseSensitive.value,
      },
    }),
  );
}

function onReplaceAll() {
  if (!query.value || stats.value.total === 0) return;
  window.dispatchEvent(
    new CustomEvent('solomd:mobile-find-action', {
      detail: {
        action: 'replaceAll',
        query: query.value,
        replace: replaceText.value,
        caseSensitive: caseSensitive.value,
      },
    }),
  );
}

function toggleReplaceRow() {
  replaceOpen.value = !replaceOpen.value;
  if (replaceOpen.value && query.value) {
    nextTick(() => {
      replaceInputRef.value?.focus();
    });
  }
}

function toggleCaseSensitive() {
  caseSensitive.value = !caseSensitive.value;
}

function onSearchInVault() {
  onClose();
  window.dispatchEvent(
    new CustomEvent('solomd:open-right-pane', {
      detail: { pane: 'search', query: query.value },
    }),
  );
}

function onClear() {
  query.value = '';
  nextTick(() => {
    inputRef.value?.focus();
  });
}

function onClose() {
  if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
  emit('close');
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    onClose();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (event.shiftKey) onPrev();
    else onNext();
  }
}

function onReplaceKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    onClose();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    onReplace();
  }
}

watch(
  () => props.initialQuery,
  (newVal) => {
    if (newVal !== undefined && newVal !== query.value) {
      query.value = newVal;
    }
  },
);

onMounted(() => {
  window.addEventListener('solomd:mobile-find-stats', onStatsReceived);
  nextTick(() => {
    inputRef.value?.focus();
    if (query.value) {
      inputRef.value?.select();
      dispatchSearch();
    }
  });
});

onBeforeUnmount(() => {
  window.removeEventListener('solomd:mobile-find-stats', onStatsReceived);
  window.dispatchEvent(
    new CustomEvent('solomd:mobile-find-action', {
      detail: {
        action: 'close',
      },
    }),
  );
});
</script>

<template>
  <div class="mobile-find-bar" role="search" :aria-label="t('find.find')">
    <!-- Primary row: replace toggle, search field + Aa + count, prev/next, vault jump, done -->
    <div class="mobile-find-bar__row">
      <button
        type="button"
        class="mobile-find-bar__toggle-btn"
        :class="{ 'is-open': replaceOpen }"
        :aria-expanded="replaceOpen"
        :aria-label="t('mobileUi.replaceToggle')"
        :title="t('mobileUi.replaceToggle')"
        @pointerdown.prevent
        @click="toggleReplaceRow"
      >
        <svg
          class="mobile-find-bar__chevron"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <polyline points="9 18 15 12 9 6" />
        </svg>
      </button>

      <div class="mobile-find-bar__field">
        <span class="mobile-find-bar__search-icon" aria-hidden="true">
          <Icon name="search" :size="13" />
        </span>

        <input
          ref="inputRef"
          v-model="query"
          type="text"
          class="mobile-find-bar__input"
          :placeholder="t('find.findPlaceholder')"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="off"
          spellcheck="false"
          @keydown="onKeydown"
        />

        <button
          v-if="query"
          type="button"
          class="mobile-find-bar__clear-btn"
          :title="t('settings.clear')"
          :aria-label="t('settings.clear')"
          @pointerdown.prevent
          @click="onClear"
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>

        <button
          type="button"
          class="mobile-find-bar__case-btn"
          :class="{ 'is-active': caseSensitive }"
          :aria-pressed="caseSensitive"
          :title="t('mobileUi.caseSensitive')"
          :aria-label="t('mobileUi.caseSensitive')"
          @pointerdown.prevent
          @click="toggleCaseSensitive"
        >
          Aa
        </button>

        <span
          v-if="query"
          class="mobile-find-bar__badge"
          :class="{ 'is-zero': stats.total === 0 }"
        >
          {{ stats.total > 0 ? `${stats.index}/${stats.total}` : t('mobileUi.findZero') }}
        </span>
      </div>

      <div class="mobile-find-bar__nav">
        <button
          type="button"
          class="mobile-find-bar__arrow-btn"
          :disabled="stats.total === 0"
          :title="t('find.previous')"
          :aria-label="t('find.previous')"
          @pointerdown.prevent
          @click="onPrev"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="18 15 12 9 6 15" />
          </svg>
        </button>

        <button
          type="button"
          class="mobile-find-bar__arrow-btn"
          :disabled="stats.total === 0"
          :title="t('find.next')"
          :aria-label="t('find.next')"
          @pointerdown.prevent
          @click="onNext"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
      </div>

      <button
        type="button"
        class="mobile-find-bar__vault-btn"
        :title="t('mobileUi.vaultSearch')"
        @click="onSearchInVault"
      >
        {{ t('mobileUi.searchInVault') }}
      </button>

      <button
        type="button"
        class="mobile-find-bar__done-btn"
        @click="onClose"
      >
        {{ t('common.done') }}
      </button>
    </div>

    <!-- Expandable secondary row: replace input, replace one, replace all -->
    <Transition name="replace-slide">
      <div v-if="replaceOpen" class="mobile-find-bar__row mobile-find-bar__row--replace">
        <div class="mobile-find-bar__field mobile-find-bar__field--replace">
          <input
            ref="replaceInputRef"
            v-model="replaceText"
            type="text"
            class="mobile-find-bar__input"
            :placeholder="t('mobileUi.replacePlaceholder')"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
            @keydown="onReplaceKeydown"
          />
        </div>

        <button
          type="button"
          class="mobile-find-bar__action-btn"
          :disabled="!query || stats.total === 0"
          @pointerdown.prevent
          @click="onReplace"
        >
          {{ t('mobileUi.replaceOne') }}
        </button>

        <button
          type="button"
          class="mobile-find-bar__action-btn mobile-find-bar__action-btn--all"
          :disabled="!query || stats.total === 0"
          @pointerdown.prevent
          @click="onReplaceAll"
        >
          {{ t('mobileUi.replaceAll') }}
        </button>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.mobile-find-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 8px;
  background: color-mix(in srgb, var(--bg-elev) 84%, transparent);
  backdrop-filter: blur(20px) saturate(165%);
  -webkit-backdrop-filter: blur(20px) saturate(165%);
  border-bottom: 1px solid color-mix(in srgb, var(--accent) 16%, var(--border));
  box-shadow: 0 6px 20px -6px rgba(0, 0, 0, 0.12);
  user-select: none;
  z-index: 48;
  flex-shrink: 0;
  box-sizing: border-box;
}

.mobile-find-bar__row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  min-width: 0;
}

.mobile-find-bar__row--replace {
  padding-left: 31px;
}

.mobile-find-bar__toggle-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  flex-shrink: 0;
  padding: 0;
  transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  -webkit-tap-highlight-color: transparent;
}

.mobile-find-bar__toggle-btn:active,
.mobile-find-bar__toggle-btn.is-open {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  border-color: color-mix(in srgb, var(--accent) 26%, transparent);
  color: var(--accent);
}

.mobile-find-bar__chevron {
  transition: transform 0.16s cubic-bezier(0.16, 1, 0.3, 1);
}

.mobile-find-bar__toggle-btn.is-open .mobile-find-bar__chevron {
  transform: rotate(90deg);
}

.mobile-find-bar__field {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 7px;
  background: color-mix(in srgb, var(--bg) 90%, transparent);
  border: 1px solid var(--border);
  border-radius: 10px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
  box-sizing: border-box;
}

.mobile-find-bar__field:focus-within {
  border-color: color-mix(in srgb, var(--accent) 65%, transparent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent);
}

.mobile-find-bar__search-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  flex-shrink: 0;
}

.mobile-find-bar__input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  outline: none;
  padding: 0;
  line-height: normal;
}

.mobile-find-bar__input::placeholder {
  color: var(--text-faint);
  font-size: 12.5px;
}

.mobile-find-bar__clear-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  border: none;
  background: var(--bg-hover);
  color: var(--text-muted);
  cursor: pointer;
  flex-shrink: 0;
  padding: 0;
  transition: all 0.12s ease;
}

.mobile-find-bar__clear-btn:active {
  background: var(--border);
  color: var(--text);
}

.mobile-find-bar__case-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 22px;
  min-width: 24px;
  padding: 0 4px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: -0.3px;
  cursor: pointer;
  flex-shrink: 0;
  transition: all 0.12s ease;
  -webkit-tap-highlight-color: transparent;
}

.mobile-find-bar__case-btn.is-active {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  border-color: color-mix(in srgb, var(--accent) 42%, transparent);
  color: var(--accent);
}

.mobile-find-bar__badge {
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  padding: 1px 5px;
  border-radius: 6px;
  white-space: nowrap;
  flex-shrink: 0;
}

.mobile-find-bar__badge.is-zero {
  color: var(--danger, #dc2626);
  background: color-mix(in srgb, var(--danger, #dc2626) 12%, transparent);
}

.mobile-find-bar__nav {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.mobile-find-bar__arrow-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  color: var(--text);
  cursor: pointer;
  transition: all 0.12s ease;
  -webkit-tap-highlight-color: transparent;
  padding: 0;
}

.mobile-find-bar__arrow-btn:active:not(:disabled) {
  background: var(--bg-hover);
  color: var(--accent);
  transform: scale(0.95);
}

.mobile-find-bar__arrow-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.mobile-find-bar__vault-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 7px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--border) 90%, transparent);
  background: color-mix(in srgb, var(--bg) 86%, transparent);
  color: var(--text-muted);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: all 0.12s ease;
  -webkit-tap-highlight-color: transparent;
}

.mobile-find-bar__vault-btn:active {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  border-color: color-mix(in srgb, var(--accent) 36%, transparent);
  color: var(--accent);
}

.mobile-find-bar__done-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 6px;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: opacity 0.12s ease, background-color 0.12s ease;
  -webkit-tap-highlight-color: transparent;
}

.mobile-find-bar__done-btn:active {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}

.mobile-find-bar__action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid color-mix(in srgb, var(--accent) 32%, var(--border));
  background: color-mix(in srgb, var(--accent) 10%, var(--bg));
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: all 0.12s ease;
  -webkit-tap-highlight-color: transparent;
}

.mobile-find-bar__action-btn--all {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}

.mobile-find-bar__action-btn:active:not(:disabled) {
  transform: scale(0.96);
  opacity: 0.9;
}

.mobile-find-bar__action-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* Smooth slide transition for replace row */
.replace-slide-enter-active,
.replace-slide-leave-active {
  transition: opacity 0.16s cubic-bezier(0.16, 1, 0.3, 1), transform 0.16s cubic-bezier(0.16, 1, 0.3, 1);
  transform-origin: top center;
}

.replace-slide-enter-from,
.replace-slide-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

/* Compact adjustments for narrow Android phones (<380px) */
@media (max-width: 380px) {
  .mobile-find-bar {
    padding: 5px 6px;
  }

  .mobile-find-bar__row {
    gap: 4px;
  }

  .mobile-find-bar__arrow-btn {
    width: 26px;
  }

  .mobile-find-bar__vault-btn {
    padding: 0 5px;
    font-size: 11px;
  }

  .mobile-find-bar__done-btn {
    padding: 0 4px;
    font-size: 12.5px;
  }
}

/* Compact vertical profile for mobile landscape (e.g. 844x390) */
@media (max-height: 440px) {
  .mobile-find-bar {
    padding: 4px 10px;
    gap: 4px;
  }

  .mobile-find-bar__field,
  .mobile-find-bar__action-btn {
    height: 28px;
  }

  .mobile-find-bar__toggle-btn,
  .mobile-find-bar__arrow-btn,
  .mobile-find-bar__vault-btn,
  .mobile-find-bar__done-btn {
    height: 28px;
  }
}
</style>
