<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';
import { DsModal } from '../ui';
import BrandMark from './BrandMark.vue';
import { copyPlainText } from '../lib/code-copy';
import { useSettingsStore } from '../stores/settings';
import { useToastsStore } from '../stores/toasts';
import { checkForUpdate, sharedUpdaterState, type UpdateResult } from '../lib/check-update';
import UpdateModal from './UpdateModal.vue';
import { useI18n } from '../i18n';

defineProps<{ open: boolean }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open-sponsor'): void;
  (e: 'open-settings'): void;
}>();

const { t } = useI18n();
const settings = useSettingsStore();
const toasts = useToastsStore();

const VERSION = ref('1.0.17');
const copied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | null = null;

const checkingUpdate = ref(false);
const showUpdateModal = ref(false);
const foundUpdate = ref<UpdateResult | null>(null);
const updateStatus = ref<{
  checked: boolean;
  hasUpdate: boolean;
  latestVersion?: string;
  url?: string;
  error?: boolean;
} | null>(null);

function openSponsor() {
  emit('close');
  emit('open-sponsor');
}

function openSettings() {
  emit('close');
  emit('open-settings');
}

onMounted(async () => {
  try {
    VERSION.value = await getVersion();
  } catch {
    VERSION.value = '1.0.17';
  }
});

onBeforeUnmount(() => {
  if (copyTimer) {
    clearTimeout(copyTimer);
    copyTimer = null;
  }
});

const links = {
  website: 'https://github.com/maobukeai/catstep-md',
  github: 'https://github.com/maobukeai/catstep-md',
  releases: 'https://github.com/maobukeai/catstep-md/releases',
  sponsor: 'https://github.com/sponsors/maobukeai',
};

const featureCards = [
  { id: 'live', key: 'aboutPro.featLive', tone: 'aurora' },
  { id: 'cross', key: 'aboutPro.featCross', tone: 'sky' },
  { id: 'local', key: 'aboutPro.featLocal', tone: 'emerald' },
  { id: 'ai', key: 'aboutPro.featAi', tone: 'violet' },
] as const;

async function visit(url: string) {
  try {
    await openUrl(url);
  } catch (e) {
    console.error('failed to open url', e);
  }
}

async function copyVersion() {
  const text = `Catstep MD v${VERSION.value} · Tauri 2 · Vue 3 · Rust`;
  try {
    await copyPlainText(text);
    copied.value = true;
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch (e) {
    console.error('failed to copy version', e);
  }
}

async function manualCheckUpdate() {
  if (sharedUpdaterState.isDownloading || sharedUpdaterState.isInstalling || sharedUpdaterState.status === 'completed') {
    foundUpdate.value = sharedUpdaterState.updateInfo;
    showUpdateModal.value = true;
    return;
  }
  checkingUpdate.value = true;
  try {
    const r = await checkForUpdate();
    if (r.error) {
      updateStatus.value = { checked: true, hasUpdate: false, error: true };
      toasts.error(t('settings.updateCheckFailed'));
    } else if (r.hasUpdate) {
      updateStatus.value = {
        checked: true,
        hasUpdate: true,
        latestVersion: r.latest || '',
        url: r.url,
      };
      foundUpdate.value = r;
      showUpdateModal.value = true;
    } else {
      updateStatus.value = { checked: true, hasUpdate: false };
      toasts.info(t('settings.upToDate'));
    }
  } catch (e) {
    updateStatus.value = { checked: true, hasUpdate: false, error: true };
    toasts.error(String(e));
  } finally {
    checkingUpdate.value = false;
  }
}
</script>

<template>
  <DsModal
    :model-value="open"
    width="440px"
    panel-class="about-panel"
    body-padding="16px 18px 14px"
    @update:model-value="emit('close')"
  >
    <div class="about">
      <!-- Floating close button in the top right -->
      <button
        class="about__close-btn"
        type="button"
        :aria-label="t('common.close')"
        :title="`${t('common.close')} (Esc)`"
        @click="emit('close')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>

      <!-- Brand Logo -->
      <div class="about__brand-wrap">
        <BrandMark class="brand" :size="56" label="Catstep MD" />
      </div>

      <h2 class="about__name">
        <span>Catstep MD</span>
      </h2>

      <!-- Interactive Version Pill -->
      <button
        class="about__version-pill"
        :class="{ 'about__version-pill--copied': copied }"
        type="button"
        :title="copied ? t('toast.copied') : `${t('common.copy')} v${VERSION}`"
        @click="copyVersion"
      >
        <span class="about__version-dot"></span>
        <span class="about__version-text">v{{ VERSION }}</span>
        <svg
          v-if="!copied"
          class="about__version-copy-icon"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
        </svg>
        <svg
          v-else
          class="about__version-check-icon"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
        <span v-if="copied" class="about__version-tip">{{ t('toast.copied') }}</span>
      </button>

      <!-- Tagline & Motto -->
      <div class="about__text-block">
        <p class="about__slogan">{{ t('aboutPro.tagline') }}</p>
        <p class="about__motto">Silent steps. Fluid thoughts. Just write.</p>
      </div>

      <!-- 4 Core Feature Highlight Cards -->
      <div class="about__highlights">
        <div class="about__section-label">{{ t('aboutPro.highlights') }}</div>
        <div class="about__feat-grid">
          <div
            v-for="feat in featureCards"
            :key="feat.id"
            class="about__feat-card"
            :class="`about__feat-card--${feat.tone}`"
          >
            <span class="about__feat-icon" aria-hidden="true">
              <svg v-if="feat.id === 'live'" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
              </svg>
              <svg v-else-if="feat.id === 'cross'" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="2" y="3" width="14" height="10" rx="2" />
                <path d="M8 21h4" />
                <path d="M10 13v8" />
                <rect x="16" y="8" width="6" height="11" rx="1.5" />
              </svg>
              <svg v-else-if="feat.id === 'local'" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <path d="m9 12 2 2 4-4" />
              </svg>
              <svg v-else width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="4" y="4" width="16" height="16" rx="2" />
                <rect x="9" y="9" width="6" height="6" />
                <path d="M15 2v2" />
                <path d="M15 20v2" />
                <path d="M2 15h2" />
                <path d="M2 9h2" />
                <path d="M20 15h2" />
                <path d="M20 9h2" />
                <path d="M9 2v2" />
                <path d="M9 20v2" />
              </svg>
            </span>
            <span class="about__feat-text">{{ t(feat.key) }}</span>
          </div>
        </div>
      </div>

      <!-- Version & Updates Glass Card -->
      <div class="about__update-card">
        <div class="about__update-row">
          <div class="about__update-info">
            <div class="about__update-title-row">
              <span class="about__update-title">{{ t('settings.checkUpdate') }}</span>
              <span
                v-if="updateStatus && !updateStatus.error && !updateStatus.hasUpdate"
                class="about__update-badge about__update-badge--latest"
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                {{ t('settings.upToDate') }}
              </span>
              <span
                v-else-if="updateStatus && updateStatus.hasUpdate"
                class="about__update-badge about__update-badge--new"
              >
                {{ t('settings.newVersionBadge') }} v{{ updateStatus.latestVersion }}
              </span>
              <span
                v-else-if="updateStatus && updateStatus.error"
                class="about__update-badge about__update-badge--err"
              >
                {{ t('settings.downloadFailed') }}
              </span>
            </div>
            <p class="about__update-desc">
              {{ t('about.version') }}: v{{ VERSION }}
            </p>
          </div>

          <button
            class="about__check-btn"
            :class="{ 'is-checking': checkingUpdate }"
            type="button"
            :disabled="checkingUpdate"
            @click="manualCheckUpdate"
          >
            <svg
              v-if="checkingUpdate"
              class="is-spinning"
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M21 12a9 9 0 1 1-6.219-8.56" />
            </svg>
            <svg
              v-else
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
            </svg>
            <span>{{ checkingUpdate ? t('settings.checkingUpdate') : t('settings.btnCheckUpdate') }}</span>
          </button>
        </div>

        <div class="about__update-divider"></div>
        <div class="about__update-row about__update-row--sub">
          <div class="about__update-info">
            <span class="about__update-subtext">{{ t('settings.autoCheckUpdate') }}</span>
          </div>
          <label class="setting-switch" :title="t('settings.autoCheckUpdate')">
            <input
              type="checkbox"
              :checked="settings.autoCheckUpdate"
              @change="settings.toggleAutoCheckUpdate()"
            />
            <span class="setting-switch__slider"></span>
          </label>
        </div>
      </div>

      <!-- 2x2 Quick Links Grid -->
      <div class="about__grid">
        <button
          class="about__card"
          type="button"
          :title="links.website"
          @click="visit(links.website)"
        >
          <div class="about__card-icon-wrap about__card-icon--web">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10" />
              <line x1="2" y1="12" x2="22" y2="12" />
              <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
            </svg>
          </div>
          <div class="about__card-content">
            <div class="about__card-title-row">
              <span class="about__card-title">{{ t('about.website') }}</span>
              <svg class="about__card-arrow" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <line x1="7" y1="17" x2="17" y2="7" />
                <polyline points="7 7 17 7 17 17" />
              </svg>
            </div>
            <div class="about__card-sub">catstep-md</div>
          </div>
        </button>

        <button
          class="about__card"
          type="button"
          :title="links.github"
          @click="visit(links.github)"
        >
          <div class="about__card-icon-wrap about__card-icon--github">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
              <path fill-rule="evenodd" clip-rule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
            </svg>
          </div>
          <div class="about__card-content">
            <div class="about__card-title-row">
              <span class="about__card-title">{{ t('about.github') }}</span>
              <svg class="about__card-arrow" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <line x1="7" y1="17" x2="17" y2="7" />
                <polyline points="7 7 17 7 17 17" />
              </svg>
            </div>
            <div class="about__card-sub">Open Source · MIT</div>
          </div>
        </button>

        <button
          class="about__card"
          type="button"
          :title="links.releases"
          @click="visit(links.releases)"
        >
          <div class="about__card-icon-wrap about__card-icon--releases">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
              <path d="M5 3v4" />
              <path d="M19 17v4" />
              <path d="M3 5h4" />
              <path d="M17 19h4" />
            </svg>
          </div>
          <div class="about__card-content">
            <div class="about__card-title-row">
              <span class="about__card-title">{{ t('about.releases') }}</span>
              <svg class="about__card-arrow" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <line x1="7" y1="17" x2="17" y2="7" />
                <polyline points="7 7 17 7 17 17" />
              </svg>
            </div>
            <div class="about__card-sub">{{ t('settings.releaseNotes') }}</div>
          </div>
        </button>

        <button
          class="about__card"
          type="button"
          :title="t('about.sponsor')"
          @click="openSponsor"
        >
          <div class="about__card-icon-wrap about__card-icon--sponsor">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
            </svg>
          </div>
          <div class="about__card-content">
            <div class="about__card-title-row">
              <span class="about__card-title">{{ t('about.sponsor') }}</span>
              <svg class="about__card-arrow" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <line x1="7" y1="17" x2="17" y2="7" />
                <polyline points="7 7 17 7 17 17" />
              </svg>
            </div>
            <div class="about__card-sub">GitHub Sponsors</div>
          </div>
        </button>
      </div>

      <!-- Footer: Preferences Link & Tech Stack Tags -->
      <div class="about__footer">
        <button
          class="about__settings-link"
          type="button"
          :title="`${t('menubar.preferences')} (Ctrl+,)`"
          @click="openSettings"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="3"/>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>
          </svg>
          <span>{{ t('menubar.preferences') }} (Ctrl+,)</span>
        </button>

        <div class="about__stack-tags">
          <span class="about__tag">Tauri 2</span>
          <span class="about__tag">Rust</span>
          <span class="about__tag">Vue 3</span>
          <span class="about__tag">CodeMirror 6</span>
        </div>
        <div class="about__copyright">
          © 2026 maobukeai · Open Source under MIT License
        </div>
      </div>
    </div>
  </DsModal>
  <UpdateModal v-model="showUpdateModal" :update-info="foundUpdate" />
</template>

<style scoped>
.about {
  position: relative;
  text-align: center;
  padding: 2px 0 0;
}

/* Floating top-right close button */
.about__close-btn {
  position: absolute;
  top: -4px;
  right: -4px;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
  z-index: 10;
}
.about__close-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.about__close-btn:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}

/* Brand logo */
.about__brand-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin: 2px 0 8px;
}

.brand {
  position: relative;
  width: 56px;
  height: 56px;
  border-radius: 14px;
  border: 1px solid var(--border);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
}

/* App Title */
.about__name {
  position: relative;
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--text);
  letter-spacing: -0.02em;
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 8px;
}

/* Interactive Version Pill */
.about__version-pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin: 5px 0 8px;
  padding: 2px 9px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 6px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.about__version-pill:hover {
  border-color: var(--accent);
  color: var(--text);
  background: var(--bg-hover);
}
.about__version-pill:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}
.about__version-pill--copied {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent);
}
.about__version-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #10b981;
}
.about__version-text {
  font-weight: 600;
}
.about__version-copy-icon {
  opacity: 0.55;
  transition: opacity var(--dur-fast) var(--ease);
}
.about__version-pill:hover .about__version-copy-icon {
  opacity: 0.95;
}
.about__version-check-icon {
  color: var(--accent);
}
.about__version-tip {
  font-size: 10px;
  font-weight: 600;
  color: var(--accent);
}

/* Tagline & Motto */
.about__text-block {
  position: relative;
  margin-bottom: 10px;
}
.about__slogan {
  margin: 0 0 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  line-height: 1.45;
}
.about__motto {
  margin: 0;
  font-size: 11px;
  font-weight: 400;
  color: var(--text-muted);
  font-style: italic;
}

/* 4 Core Feature Highlight Cards */
.about__highlights {
  position: relative;
  margin-bottom: 10px;
  text-align: left;
}
.about__section-label {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: 5px;
  padding-left: 1px;
}
.about__feat-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.about__feat-card {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  transition: border-color var(--dur-fast) var(--ease);
}
.about__feat-card:hover {
  border-color: color-mix(in srgb, var(--text) 18%, var(--border));
}
.about__feat-icon {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--bg);
  border: 1px solid var(--border);
  color: var(--text-muted);
}
.about__feat-text {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text);
  line-height: 1.3;
  min-width: 0;
}

/* Version & Update Card */
.about__update-card {
  position: relative;
  margin-bottom: 10px;
  padding: 9px 11px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 8px;
  text-align: left;
}
.about__update-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.about__update-row--sub {
  padding-top: 1px;
}
.about__update-divider {
  height: 1px;
  background: var(--border);
  margin: 7px 0;
}
.about__update-info {
  flex: 1;
  min-width: 0;
}
.about__update-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.about__update-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}
.about__update-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  font-weight: 500;
}
.about__update-badge--latest {
  background: rgba(16, 185, 129, 0.12);
  color: #10b981;
  border: 1px solid rgba(16, 185, 129, 0.25);
}
.about__update-badge--new {
  background: var(--accent-soft);
  color: var(--accent);
  border: 1px solid var(--accent-ring);
  font-weight: 600;
}
.about__update-badge--err {
  background: rgba(239, 68, 68, 0.12);
  color: #ef4444;
  border: 1px solid rgba(239, 68, 68, 0.25);
}
.about__update-desc {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--text-muted);
}
.about__update-subtext {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text);
  display: block;
}
.about__check-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font-size: 11px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.about__check-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--bg-hover);
}
.about__check-btn:disabled {
  opacity: 0.7;
  cursor: not-allowed;
}
.about__check-btn .is-spinning {
  animation: about-spin 1s linear infinite;
}
@keyframes about-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

/* Switch styling */
.setting-switch {
  position: relative;
  display: inline-block;
  width: 32px;
  height: 18px;
  flex-shrink: 0;
}
.setting-switch input {
  opacity: 0;
  width: 0;
  height: 0;
}
.setting-switch__slider {
  position: absolute;
  cursor: pointer;
  inset: 0;
  background-color: var(--border, #d1d5db);
  transition: 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  border-radius: 18px;
}
.setting-switch__slider:before {
  position: absolute;
  content: "";
  height: 12px;
  width: 12px;
  left: 3px;
  bottom: 3px;
  background-color: #ffffff;
  transition: 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  border-radius: 50%;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
}
.setting-switch input:checked + .setting-switch__slider {
  background-color: var(--accent, #0366d6);
}
.setting-switch input:checked + .setting-switch__slider:before {
  transform: translateX(14px);
}

/* 2x2 Quick Links Grid */
.about__grid {
  position: relative;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  margin-bottom: 10px;
}
.about__card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  cursor: pointer;
  text-align: left;
  color: var(--text);
  font: inherit;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
  position: relative;
  overflow: hidden;
  min-width: 0;
}
.about__card:hover {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
  background: var(--bg-elev);
}
.about__card:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}
.about__card-icon-wrap {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--bg-elev);
  color: var(--text-muted);
}
.about__card:hover .about__card-icon-wrap {
  color: var(--text);
}
.about__card-content {
  flex: 1;
  min-width: 0;
}
.about__card-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}
.about__card-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.about__card-arrow {
  color: var(--text-muted);
  opacity: 0.45;
  flex-shrink: 0;
  transition: opacity var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.about__card:hover .about__card-arrow {
  opacity: 1;
  color: var(--accent);
}
.about__card-sub {
  font-size: 10px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 1px;
}

/* Footer & Tech Tags */
.about__footer {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.about__settings-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-muted);
  background: transparent;
  border: none;
  cursor: pointer;
  padding: 3px 8px;
  border-radius: 5px;
  font-family: inherit;
  transition: color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.about__settings-link:hover {
  color: var(--accent);
  background: var(--bg-hover);
}
.about__stack-tags {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 5px;
}
.about__tag {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  color: var(--text-muted);
}
.about__copyright {
  font-size: 10px;
  color: var(--text-faint);
  line-height: 1.4;
}
</style>

<style>
.about-panel {
  background: var(--bg) !important;
  border: 1px solid var(--border) !important;
  border-radius: 12px !important;
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.16) !important;
}

.about-panel::before {
  display: none !important;
}

:root[data-theme="dark"] .about-panel {
  border-color: var(--border) !important;
  box-shadow: 0 20px 48px rgba(0, 0, 0, 0.5) !important;
}

@media (max-width: 480px) {
  .about__feat-grid,
  .about__grid {
    grid-template-columns: 1fr;
  }
  .about__update-row {
    flex-wrap: wrap;
  }
}

:root.narrow-viewport .about-panel {
  width: calc(100vw - 24px) !important;
  max-width: calc(100vw - 24px) !important;
}

:root.narrow-viewport .about__feat-grid,
:root.narrow-viewport .about__grid {
  grid-template-columns: 1fr;
}

:root.narrow-viewport .about__update-row {
  flex-wrap: wrap;
}
</style>
