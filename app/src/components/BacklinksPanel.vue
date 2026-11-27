<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useTabsStore } from '../stores/tabs';
import { useWorkspaceIndexStore, type BacklinkRef } from '../stores/workspaceIndex';
import { useFiles } from '../composables/useFiles';
import { useI18n } from '../i18n';

const tabs = useTabsStore();
const idx = useWorkspaceIndexStore();
const files = useFiles();
const { t } = useI18n();

defineProps<{ collapsed?: boolean }>();
const emit = defineEmits<{ close: []; 'toggle-collapse': [] }>();

const refs = ref<BacklinkRef[]>([]);
const loading = ref(false);

/** Stem (filename without extension) of the active tab's file. Used as the
 * canonical wikilink target to look up backlinks for. */
const activeStem = computed(() => {
  const t = tabs.activeTab;
  if (!t || !t.fileName) return null;
  return t.fileName.replace(/\.[^.]+$/, '');
});

async function reload() {
  if (!activeStem.value) {
    refs.value = [];
    return;
  }
  loading.value = true;
  try {
    refs.value = await idx.backlinksFor(activeStem.value);
  } finally {
    loading.value = false;
  }
}

watch(activeStem, () => {
  reload();
});

watch(
  () => idx.entries.length,
  () => {
    reload();
  },
);

onMounted(() => {
  reload();
});

async function openBacklink(ref: BacklinkRef) {
  await files.openPath(ref.from_path, { bypassNewWindow: true });
  // After open, the tab change won't trigger a scroll. Use timeout to give
  // the editor view a tick to mount, then dispatch outline-goto for line nav.
  setTimeout(() => {
    window.dispatchEvent(
      new CustomEvent('solomd:outline-goto', {
        detail: { line: ref.line, paneId: undefined },
      }),
    );
  }, 200);
}

onBeforeUnmount(() => {});
</script>

<template>
  <div class="backlinks">
    <header class="backlinks__head">
      <div class="backlinks__title-group rs-pane-title-group" :title="collapsed ? '展开面板' : '折叠面板'">
        <span class="rs-pane-chevron" :class="{ 'is-collapsed': collapsed }">
          <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <polyline points="4 6 8 10 12 6" />
          </svg>
        </span>
        <span class="backlinks__title">{{ t('backlinks.heading') }}</span>
        <span v-if="!loading" class="backlinks__count">{{ refs.length }}</span>
      </div>
      <button
        class="rs-pane-close"
        type="button"
        :title="t('rightSidebar.hidePane')"
        @click.stop="emit('close')"
      >
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <line x1="3" y1="3" x2="13" y2="13"/>
          <line x1="13" y1="3" x2="3" y2="13"/>
        </svg>
      </button>
    </header>

    <div v-show="!collapsed" class="backlinks__body">
      <div v-if="loading" class="backlinks__empty">{{ t('backlinks.loading') }}</div>
      <div v-else-if="!idx.ready" class="backlinks__empty">{{ t('backlinks.openFolder') }}</div>
      <div v-else-if="!activeStem" class="backlinks__empty">{{ t('backlinks.noActive') }}</div>
      <div v-else-if="refs.length === 0" class="backlinks__empty">{{ t('backlinks.noResults') }}</div>

      <ul v-else class="backlinks__list">
        <li v-for="(r, i) in refs" :key="`${r.from_path}-${r.line}-${i}`" class="backlinks__item">
          <button class="backlinks__row" @click="openBacklink(r)">
            <div class="backlinks__file">{{ r.from_name }}</div>
            <div class="backlinks__loc">L{{ r.line }}</div>
            <pre class="backlinks__ctx" v-if="r.context.length > 0">{{ r.context.join('\n') }}</pre>
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.backlinks {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg);
  border-left: 1px solid var(--border);
  overflow: hidden;
}
.backlinks__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 36px;
  box-sizing: border-box;
  padding: 0 10px 0 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-soft) 56%, var(--bg-elev));
}
.backlinks__title-group {
  display: flex;
  align-items: center;
  gap: 6px;
}
.backlinks__title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.backlinks__count {
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 24%, transparent);
  border-radius: 999px;
  padding: 0 7px;
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
  color: var(--accent, #ff9f40);
  font-variant-numeric: tabular-nums;
}
.backlinks__empty {
  padding: 24px 16px;
  text-align: center;
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.6;
}
.backlinks__list {
  list-style: none;
  margin: 0;
  padding: 8px;
  overflow-x: hidden;
  overflow-y: auto;
  flex: 1;
}
.backlinks__item + .backlinks__item {
  margin-top: 6px;
}
.backlinks__row {
  display: block;
  width: 100%;
  text-align: left;
  background: color-mix(in srgb, var(--bg-soft) 72%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 12%, var(--border));
  padding: 9px 11px;
  border-radius: 12px;
  cursor: pointer;
  transition: border-color 0.18s ease, box-shadow 0.18s ease, transform 0.18s var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.backlinks__row:hover {
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 44%, var(--border));
  transform: translateY(-1px);
  box-shadow: 0 6px 16px -8px color-mix(in srgb, var(--accent, #ff9f40) 32%, transparent);
}
.backlinks__file {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  display: inline-block;
}
.backlinks__loc {
  display: inline-block;
  margin-left: 8px;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent, #ff9f40) 12%, transparent);
  font-size: 10px;
  font-weight: 600;
  color: var(--accent, #ff9f40);
  font-variant-numeric: tabular-nums;
}
.backlinks__ctx {
  margin: 6px 0 0;
  padding: 6px 9px;
  background: var(--bg);
  border: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  border-radius: 8px;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-muted);
  white-space: pre-wrap;
  word-break: break-word;
  border-left: 2.5px solid var(--accent);
}
@media (prefers-reduced-motion: reduce) {
  .backlinks__row {
    transition-duration: 0.01ms !important;
  }
}
</style>
