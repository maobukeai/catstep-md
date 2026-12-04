<script setup lang="ts">
/**
 * AIRewriteOverlay — v2.0 F4 inline AI rewrite floating panel.
 *
 * Triggered by the `solomd:ai-rewrite-open` custom event (dispatched from
 * `cm-ai-rewrite.ts` on Cmd-J). Lets the user pick an action (rewrite /
 * shorten / expand / translate / explain / custom prompt), streams the
 * proposed text from the chosen provider, and emits accept / cancel events
 * back to App.vue.
 *
 * Streaming flow:
 *   1. User opens overlay (selection captured in `range`).
 *   2. User picks an action; we call `ai_rewrite` (returns request_id).
 *   3. We listen for `solomd://ai-chunk` / `-done` / `-error` events,
 *      filtering by request_id, and append chunks to `proposed`.
 *   4. Accept (Cmd+Enter) → dispatch `solomd:ai-rewrite-accept`.
 *      Reject (Esc) → dispatch `solomd:ai-rewrite-cancel`.
 *      Re-roll → cancel + restart with same action.
 *
 * Provider config (provider id, model, base URL, key-presence) is supplied
 * by the parent so this component never reaches into the settings store
 * directly.
 */

import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { aiCancel, aiHasKey, aiRewrite } from '../lib/commands';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { ACTIONS, providerById, type AIAction, type ProviderId } from '../lib/ai-providers';
import { REWRITE_TONES, type RewriteTone, type RewriteToneId } from '../lib/agent-personas';
import {
  promptLang,
  resolveActionPrompt,
  type PromptOverrides,
} from '../lib/prompt-templates';
import {
  AI_REWRITE_OPEN_EVENT,
  AI_REWRITE_ACCEPT_EVENT,
  AI_REWRITE_CANCEL_EVENT,
  type AIRewriteOpenDetail,
  type AIRewriteAcceptDetail,
} from '../lib/cm-ai-rewrite';
import { useI18n } from '../i18n';

const { t, lang } = useI18n();

const props = defineProps<{
  /** Whether AI rewrite is enabled in settings. If false, we silently ignore opens. */
  enabled: boolean;
  /** Current provider id (openai / anthropic / ollama). */
  provider: ProviderId;
  /** Selected model. */
  model: string;
  /** Optional base URL override. */
  baseUrl?: string;
  /**
   * Id of the active AI profile. This is the keychain slot the key was saved
   * under, so it must travel with the request as `key_id` — without it the
   * backend falls back to a slot named after the provider, which nothing
   * writes to once profiles own their keys.
   */
  profileId?: string;
  /** Whether the user has stored a key for the current provider. */
  hasKey: boolean;
  /**
   * S21 — per-language user overrides for the rewrite-action prompts, passed
   * down from the settings store by the parent (this component deliberately
   * does not reach into the store itself). Missing / null = built-in defaults.
   */
  promptOverrides?: PromptOverrides | null;
}>();

const emit = defineEmits<{
  (e: 'open-settings', section?: string): void;
}>();

// --- State ----------------------------------------------------------------

interface Range {
  selection: string;
  from: number;
  to: number;
}

const open = ref(false);
const range = ref<Range | null>(null);
const action = ref<AIAction | null>(null);
const customPrompt = ref('');
const activeToneId = ref<RewriteToneId | null>(null);
const proposed = ref('');
const streaming = ref(false);
const streamingError = ref<string | null>(null);
const requestId = ref<string | null>(null);
const sentBanner = ref(false);

const proposedRef = ref<HTMLDivElement | null>(null);
const customTextareaRef = ref<HTMLTextAreaElement | null>(null);

/**
 * Local mirror of "does this provider have a key in keychain?". The
 * `hasKey` prop is set in App.vue by a watchEffect that only fires on
 * aiEnabled / aiProvider change, so it goes stale right after a save
 * in Settings (the keychain has the key, but the prop is still false
 * — and the action buttons stay gated). We refresh this every time
 * the overlay opens, which is cheap and authoritative.
 */
const liveHasKey = ref(false);

const providerLabel = computed(
  () => providerById(props.provider)?.label || props.provider,
);

/** The keychain slot to read/write for this request: the profile's id when the
 *  parent supplied one, else the legacy provider-named slot. */
const keySlot = computed(() => props.profileId || props.provider);

// Local runtimes (Ollama, a self-hosted OpenAI-compatible server) have no
// key to miss — `keyless` on the provider config is the single source of
// truth, mirrored by `ai_proxy::is_keyless_provider` on the Rust side.
const needsKey = computed(
  () => !providerById(props.provider)?.keyless && !liveHasKey.value,
);

async function refreshLiveHasKey(): Promise<void> {
  try {
    liveHasKey.value = await aiHasKey(keySlot.value);
    if (!liveHasKey.value && keySlot.value !== props.provider) {
      // Legacy slot, pre-profile-scoped keys.
      liveHasKey.value = await aiHasKey(props.provider);
    }
  } catch {
    liveHasKey.value = false;
  }
}

// --- Open / close ----------------------------------------------------------

function reset(): void {
  proposed.value = '';
  streamingError.value = null;
  sentBanner.value = false;
}

function close(): void {
  cancelStream();
  open.value = false;
  range.value = null;
  action.value = null;
  customPrompt.value = '';
  activeToneId.value = null;
  reset();
}

function applyToneChip(tone: RewriteTone): void {
  const customAction = ACTIONS.find((a) => a.custom) ?? null;
  if (customAction) {
    action.value = customAction;
  }
  activeToneId.value = tone.id;
  customPrompt.value = tone.buildPrompt(promptLang(lang.value));
  void nextTick(() => {
    const el = customTextareaRef.value;
    if (el) {
      el.focus();
      try {
        el.setSelectionRange(customPrompt.value.length, customPrompt.value.length);
      } catch {
        /* ignore */
      }
    }
  });
}

function onOpenEvent(ev: Event): void {
  const ce = ev as CustomEvent<AIRewriteOpenDetail & { actionId?: string }>;
  if (!ce.detail || !ce.detail.selection) return;
  if (!props.enabled) {
    emit('open-settings', 'integrations');
    return;
  }
  range.value = { ...ce.detail };
  action.value = null;
  customPrompt.value = '';
  activeToneId.value = null;
  reset();
  open.value = true;
  // Authoritative key check now, in case the prop is stale.
  void refreshLiveHasKey().then(() => {
    if (needsKey.value) {
      return;
    }
    if (ce.detail.actionId) {
      const target = ACTIONS.find((a) => a.id === ce.detail.actionId);
      if (target) void startAction(target);
    }
  });
}

function onKeydown(ev: KeyboardEvent): void {
  if (!open.value) return;
  if (ev.key === 'Escape') {
    ev.preventDefault();
    onReject();
    return;
  }
  if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
    if (proposed.value && !streaming.value && !streamingError.value) {
      ev.preventDefault();
      onAccept();
    }
  }
}

// --- Streaming -------------------------------------------------------------

let unlistenChunk: UnlistenFn | null = null;
let unlistenDone: UnlistenFn | null = null;
let unlistenError: UnlistenFn | null = null;

async function ensureListeners(): Promise<void> {
  if (unlistenChunk) return;
  unlistenChunk = await listen<{ request_id: string; chunk: string }>(
    'solomd://ai-chunk',
    (e) => {
      if (!requestId.value || e.payload.request_id !== requestId.value) return;
      proposed.value += e.payload.chunk;
      autoscroll();
    },
  );
  unlistenDone = await listen<{ request_id: string; full_text: string }>(
    'solomd://ai-done',
    (e) => {
      if (!requestId.value || e.payload.request_id !== requestId.value) return;
      if (e.payload.full_text && e.payload.full_text.length >= proposed.value.length) {
        proposed.value = e.payload.full_text;
      }
      streaming.value = false;
      requestId.value = null;
    },
  );
  unlistenError = await listen<{ request_id: string; error: string }>(
    'solomd://ai-error',
    (e) => {
      console.warn('[ai] error event', e.payload);
      if (!requestId.value || e.payload.request_id !== requestId.value) return;
      if (e.payload.error !== 'cancelled') {
        streamingError.value = e.payload.error;
      }
      streaming.value = false;
      requestId.value = null;
    },
  );
}

function autoscroll(): void {
  void nextTick(() => {
    const el = proposedRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  });
}

async function startAction(a: AIAction): Promise<void> {
  if (!range.value) {
    streamingError.value = 'No selection captured — close and re-select text.';
    streaming.value = true;
    sentBanner.value = false;
    action.value = a;
    return;
  }
  if (needsKey.value) {
    streamingError.value =
      `No API key found in keychain for "${providerLabel.value}". Open AI Settings, paste your key, click Save & verify.`;
    streaming.value = true;
    sentBanner.value = false;
    action.value = a;
    return;
  }
  const cfg = providerById(props.provider);
  const targetModel = (props.model || cfg?.defaultModel || '').trim();
  if (!targetModel) {
    streamingError.value = t('ai.needModelBeforeSave');
    streaming.value = true;
    sentBanner.value = false;
    action.value = a;
    return;
  }
  if (a.custom && !customPrompt.value.trim()) {
    action.value = a;
    return;
  }
  action.value = a;
  reset();
  streaming.value = true;
  sentBanner.value = true;
  await ensureListeners();
  // Mint the request id on the frontend so we can wire `requestId.value`
  // BEFORE invoking the command. Same race fix as AgentPanel — a fast
  // backend failure (404 / wrong key / unreachable host) can emit
  // `solomd://ai-error` before `await invoke(...)` resolves; without a
  // pre-set `requestId.value`, the error listener's id-match check drops
  // the event and the overlay hangs on "Rewriting…" with no feedback.
  const newRequestId =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  requestId.value = newRequestId;
  try {
    // S21 — the action instruction resolves per call: built-in zh/en default
    // from prompt-templates.ts unless the user overrode it for this language.
    // Prompt language follows the UI language (zh UI → zh, everything else → en).
    const plang = promptLang(lang.value);
    const userPrompt = a.custom
      ? customPrompt.value.trim()
      : resolveActionPrompt(a.id, plang, props.promptOverrides);
    const cfg = providerById(props.provider);
    const payload = {
      provider: props.provider,
      api_format: cfg?.apiFormat || 'openai',
      model: props.model || cfg?.defaultModel || '',
      system: a.system,
      user: userPrompt,
      selection: range.value.selection,
      base_url: props.baseUrl || cfg?.defaultBaseUrl || null,
      // Same slot the key was saved under. Omitting this made the backend
      // read a provider-named slot that no profile ever writes.
      key_id: props.profileId || null,
      request_id: newRequestId,
    };
    await aiRewrite<string>(payload);
  } catch (err) {
    console.error('[ai] ai_rewrite invoke threw', err);
    streaming.value = false;
    requestId.value = null;
    streamingError.value = String(err);
  }
}

async function cancelStream(): Promise<void> {
  const id = requestId.value;
  if (id) {
    try {
      await aiCancel(id);
    } catch {
      /* best-effort */
    }
  }
  streaming.value = false;
  requestId.value = null;
}

async function onReroll(): Promise<void> {
  if (!action.value) return;
  await cancelStream();
  await startAction(action.value);
}

function onAccept(): void {
  if (!range.value || !proposed.value) return;
  const detail: AIRewriteAcceptDetail = {
    from: range.value.from,
    to: range.value.to,
    replacement: proposed.value,
  };
  window.dispatchEvent(new CustomEvent(AI_REWRITE_ACCEPT_EVENT, { detail }));
  close();
}

function onReject(): void {
  window.dispatchEvent(new CustomEvent(AI_REWRITE_CANCEL_EVENT));
  close();
}

function onSetKey(): void {
  // Close the overlay before opening Settings — otherwise the overlay
  // sits on top of the Settings dialog and the user has to dismiss it
  // manually before they can configure anything.
  close();
  // AI settings live under the `integrations` category — pass the
  // section so the Settings panel jumps there directly instead of
  // landing on the default `basics` tab. (Same fix as the toolbar
  // AI button's "Enable AI rewrite first" path.)
  emit('open-settings', 'integrations');
}

watch(
  () => props.provider,
  () => {
    // Provider changed mid-overlay; clear any in-flight stream.
    if (streaming.value) cancelStream();
  },
);

onMounted(() => {
  window.addEventListener(AI_REWRITE_OPEN_EVENT, onOpenEvent as EventListener);
  window.addEventListener('keydown', onKeydown);
  // Initial sync — keeps the gate truthful even before the first open.
  void refreshLiveHasKey();
});

onBeforeUnmount(() => {
  window.removeEventListener(AI_REWRITE_OPEN_EVENT, onOpenEvent as EventListener);
  window.removeEventListener('keydown', onKeydown);
  cancelStream();
  unlistenChunk?.();
  unlistenDone?.();
  unlistenError?.();
  unlistenChunk = unlistenDone = unlistenError = null;
});
</script>

<template>
  <Transition name="ai-overlay-pop">
    <div v-if="open" class="ai-overlay__backdrop" @click.self="onReject">
      <div class="ai-overlay" role="dialog" aria-modal="true" aria-label="AI rewrite">
      <header class="ai-overlay__head">
        <span class="ai-overlay__title">{{ t('ai.rewrite') }}</span>
        <button class="ai-overlay__close" @click="onReject" aria-label="Close">×</button>
      </header>

      <!-- No-key CTA --------------------------------------------------- -->
      <div v-if="needsKey" class="ai-overlay__nokey">
        <p>{{ t('ai.noKey') }}</p>
        <button class="ai-overlay__btn ai-overlay__btn--primary" @click="onSetKey">
          {{ t('ai.setKey') }}
        </button>
      </div>

      <!-- Action picker ------------------------------------------------ -->
      <!-- #95 fix: previously this used `!customPrompt` in the condition,
           which flipped to false the moment the user typed the FIRST
           character into the textarea, hiding the picker (and the
           textarea with it) and snapping straight to the streaming
           view — so the rewrite kicked off with a one-character prompt
           on every first keypress. The textarea only needs to disappear
           once the rewrite has actually produced a `proposed` block to
           display; until then keep the picker. -->
      <div v-else-if="!action || (action.custom && !proposed)" class="ai-overlay__picker">
        <div class="ai-overlay__actions-row">
          <button
            v-for="a in ACTIONS"
            :key="a.id"
            type="button"
            class="ai-overlay__action"
            :class="{ 'ai-overlay__action--active': action?.id === a.id }"
            @click="startAction(a)"
          >
            {{ t(a.labelKey) }}
          </button>
        </div>

        <!-- 6 Quick Tone Chips: 1-click populate professional rewrite instructions -->
        <div class="ai-overlay__tones">
          <button
            v-for="tone in REWRITE_TONES"
            :key="tone.id"
            type="button"
            class="ai-overlay__tone-chip"
            :class="{ 'is-active': activeToneId === tone.id }"
            :data-tone="tone.id"
            @click="applyToneChip(tone)"
          >
            <span>{{ t(tone.labelKey) }}</span>
          </button>
        </div>

        <div v-if="action?.custom" class="ai-overlay__custom">
          <label class="ai-overlay__label">{{ t('ai.customPrompt') }}</label>
          <textarea
            ref="customTextareaRef"
            v-model="customPrompt"
            class="ai-overlay__textarea"
            rows="3"
            :placeholder="t('ai.customPrompt')"
            @input="activeToneId = null"
            @keydown.meta.enter.prevent="action && startAction(action)"
            @keydown.ctrl.enter.prevent="action && startAction(action)"
          ></textarea>
          <div class="ai-overlay__custom-foot">
            <button
              type="button"
              class="ai-overlay__btn ai-overlay__btn--primary"
              :disabled="!customPrompt.trim()"
              @click="action && startAction(action)"
            >
              <span>{{ t('ai.rewrite') }}</span>
              <span class="ai-overlay__kbd">⌘↵</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Streaming view ----------------------------------------------- -->
      <div v-else class="ai-overlay__diff">
        <div
          v-if="streaming && !streamingError"
          class="ai-overlay__banner ai-overlay__banner--live"
        >
          <span class="ai-overlay__spinner" aria-hidden="true"></span>
          <span>{{ t('ai.sending', { provider: providerLabel }) }}</span>
        </div>
        <div
          v-else-if="!streaming && !streamingError && proposed"
          class="ai-overlay__banner ai-overlay__banner--done"
        >
          {{ t('ai.proposed') }}
        </div>
        <div v-if="streamingError" class="ai-overlay__error">
          {{ streamingError }}
        </div>
        <div class="ai-overlay__columns">
          <div class="ai-overlay__col">
            <div class="ai-overlay__col-head">{{ t('ai.original') }}</div>
            <div class="ai-overlay__col-body ai-overlay__col-body--orig">
              {{ range?.selection }}
            </div>
          </div>
          <div class="ai-overlay__col">
            <div class="ai-overlay__col-head">{{ t('ai.proposed') }}</div>
            <div ref="proposedRef" class="ai-overlay__col-body ai-overlay__col-body--prop">
              <span v-if="proposed">{{ proposed }}</span>
              <span v-else-if="streaming" class="ai-overlay__placeholder">{{ t('ai.empty') }}</span>
              <span v-else class="ai-overlay__placeholder">{{ t('ai.empty') }}</span>
              <span v-if="streaming" class="ai-overlay__cursor">▌</span>
            </div>
          </div>
        </div>

        <div class="ai-overlay__buttons">
          <button class="ai-overlay__btn" @click="onReject">
            {{ t('ai.reject') }}
            <span class="ai-overlay__kbd">Esc</span>
          </button>
          <button
            class="ai-overlay__btn"
            :disabled="streaming"
            @click="onReroll"
          >
            {{ t('ai.reroll') }}
          </button>
          <button
            class="ai-overlay__btn ai-overlay__btn--primary"
            :disabled="streaming || !proposed || !!streamingError"
            @click="onAccept"
          >
            {{ t('ai.accept') }}
            <span class="ai-overlay__kbd">⌘↵</span>
          </button>
        </div>
      </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.ai-overlay__backdrop {
  position: fixed;
  inset: 0;
  background: rgba(8, 10, 18, 0.42);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: 11vh 14px 16px;
  box-sizing: border-box;
  z-index: 1100;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}
.ai-overlay {
  background:
    radial-gradient(ellipse 85% 42% at 50% 0%, color-mix(in srgb, var(--accent, #6366f1) 12%, transparent), transparent 72%),
    var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(26px) saturate(185%);
  -webkit-backdrop-filter: blur(26px) saturate(185%);
  width: min(720px, calc(100vw - 28px));
  max-width: 100%;
  max-height: 78vh;
  border-radius: 18px;
  border: 1px solid color-mix(in srgb, var(--accent, #6366f1) 28%, var(--border));
  box-shadow:
    0 28px 80px rgba(0, 0, 0, 0.42),
    0 0 0 1px color-mix(in srgb, var(--accent, #6366f1) 14%, transparent),
    inset 0 1px 0 color-mix(in srgb, #ffffff 18%, transparent);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
}
.ai-overlay__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 11px 16px;
  border-bottom: 1px solid color-mix(in srgb, var(--accent, #6366f1) 14%, var(--border));
  background: color-mix(in srgb, var(--bg-elev) 65%, transparent);
}
.ai-overlay__title {
  font-weight: 600;
  font-size: 13px;
  color: var(--text);
}
.ai-overlay__close {
  background: transparent;
  border: none;
  font-size: 20px;
  color: var(--text-faint);
  cursor: pointer;
  padding: 0 6px;
  line-height: 1;
}
.ai-overlay__close:hover { color: var(--text); }

.ai-overlay__nokey {
  padding: 24px;
  text-align: center;
}
.ai-overlay__nokey p {
  color: var(--text-muted);
  font-size: 13px;
  margin: 0 0 14px;
}

.ai-overlay__picker {
  padding: 14px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  overflow-y: auto;
  min-height: 0;
}
.ai-overlay__actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.ai-overlay__tones {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding-top: 7px;
  border-top: 1px dashed color-mix(in srgb, var(--border) 72%, transparent);
}
.ai-overlay__tone-chip {
  display: inline-flex;
  align-items: center;
  min-height: 23px;
  padding: 2px 8px;
  border-radius: 5px;
  border: 1px solid color-mix(in srgb, var(--border) 78%, transparent);
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
}
.ai-overlay__tone-chip:hover {
  border-color: color-mix(in srgb, var(--accent, #6366f1) 42%, var(--border));
  background: color-mix(in srgb, var(--text) 5%, transparent);
  color: var(--text);
}
.ai-overlay__tone-chip.is-active {
  border-color: color-mix(in srgb, var(--accent, #6366f1) 48%, transparent);
  background: color-mix(in srgb, var(--accent, #6366f1) 11%, transparent);
  color: var(--accent, #6366f1);
  font-weight: 600;
}
.ai-overlay__action {
  padding: 6px 13px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent, #6366f1) 16%, var(--border));
  background: color-mix(in srgb, var(--bg) 90%, transparent);
  color: var(--text);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.2s ease, background 0.2s ease, transform 0.2s var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), box-shadow 0.2s ease;
  animation: aiOverlayChipIn 0.3s var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)) both;
}
.ai-overlay__action:nth-child(1) { animation-delay: 0.02s; }
.ai-overlay__action:nth-child(2) { animation-delay: 0.05s; }
.ai-overlay__action:nth-child(3) { animation-delay: 0.08s; }
.ai-overlay__action:nth-child(4) { animation-delay: 0.11s; }
.ai-overlay__action:nth-child(5) { animation-delay: 0.14s; }
.ai-overlay__action:nth-child(6) { animation-delay: 0.17s; }
.ai-overlay__action:hover {
  border-color: color-mix(in srgb, var(--accent, #6366f1) 50%, var(--border));
  background: color-mix(in srgb, var(--accent, #6366f1) 10%, var(--bg));
  transform: translateY(-1px);
  box-shadow: 0 4px 12px -4px color-mix(in srgb, var(--accent, #6366f1) 28%, transparent);
}
.ai-overlay__action--active {
  border-color: var(--accent, #6366f1);
  background: color-mix(in srgb, var(--accent, #6366f1) 14%, var(--bg));
  color: var(--accent, #6366f1);
}
.ai-overlay__custom {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 6px;
}
.ai-overlay__label {
  font-size: 11px;
  color: var(--text-muted);
}
.ai-overlay__textarea {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  font: inherit;
  font-size: 12.5px;
  line-height: 1.5;
  background: color-mix(in srgb, var(--bg) 92%, transparent);
  color: var(--text);
  border: 1px solid color-mix(in srgb, var(--accent, #6366f1) 20%, var(--border));
  border-radius: 10px;
  padding: 9px 11px;
  outline: none;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.ai-overlay__textarea:focus {
  border-color: var(--accent, #6366f1);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent, #6366f1) 16%, transparent);
}
.ai-overlay__custom-foot {
  display: flex;
  justify-content: flex-end;
}

.ai-overlay__diff {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
  min-height: 0;
}
.ai-overlay__banner {
  font-size: 12px;
  color: var(--text-muted);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 8px 12px;
  display: flex;
  align-items: center;
  gap: 10px;
}
.ai-overlay__banner--live {
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--accent, #6366f1) 10%, transparent) 0%,
    color-mix(in srgb, var(--accent, #6366f1) 22%, rgba(124, 58, 237, 0.14)) 50%,
    color-mix(in srgb, var(--accent, #6366f1) 10%, transparent) 100%
  );
  background-size: 200% 100%;
  border-color: color-mix(in srgb, var(--accent, #6366f1) 42%, var(--border));
  color: var(--accent, #6366f1);
  font-weight: 500;
  border-radius: 10px;
  animation: aiOverlayShimmer 2.4s ease-in-out infinite;
}
.ai-overlay__banner--done {
  background: rgba(16, 185, 129, 0.08);
  border-color: rgba(16, 185, 129, 0.4);
  color: #059669;
  font-weight: 500;
}
.ai-overlay__spinner {
  width: 14px;
  height: 14px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: ai-overlay-spin 0.7s linear infinite;
  flex-shrink: 0;
}
@keyframes ai-overlay-spin {
  to { transform: rotate(360deg); }
}
.ai-overlay__error {
  font-size: 12px;
  color: #dc2626;
  background: rgba(220, 38, 38, 0.08);
  border: 1px solid rgba(220, 38, 38, 0.3);
  border-radius: 6px;
  padding: 8px 10px;
  white-space: pre-wrap;
  word-break: break-word;
}

.ai-overlay__columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  flex: 1;
  min-height: 160px;
  overflow: hidden;
}
.ai-overlay__col {
  display: flex;
  flex-direction: column;
  border: 1px solid color-mix(in srgb, var(--accent, #6366f1) 14%, var(--border));
  border-radius: 11px;
  background: color-mix(in srgb, var(--bg) 82%, transparent);
  overflow: hidden;
  min-width: 0;
}
.ai-overlay__col-head {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
}
.ai-overlay__col-body {
  flex: 1;
  overflow: auto;
  padding: 10px;
  font-family: var(--font-mono, monospace);
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}
.ai-overlay__col-body--orig {
  text-decoration: line-through;
  color: var(--text-muted);
}
.ai-overlay__col-body--prop {
  color: var(--text);
}
.ai-overlay__placeholder {
  color: var(--text-faint);
  font-style: italic;
}
.ai-overlay__cursor {
  display: inline-block;
  margin-left: 1px;
  animation: ai-overlay-blink 1s steps(2, start) infinite;
  color: var(--accent);
}
@keyframes ai-overlay-blink {
  to { visibility: hidden; }
}

.ai-overlay__buttons {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  padding-top: 4px;
}
.ai-overlay__btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 13px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.16s ease, background 0.16s ease, transform 0.16s ease, box-shadow 0.16s ease;
}
.ai-overlay__btn:hover:not(:disabled) {
  border-color: var(--accent);
  background: var(--bg-hover);
}
.ai-overlay__btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.ai-overlay__btn--primary {
  background: linear-gradient(135deg, var(--accent, #6366f1), color-mix(in srgb, var(--accent, #6366f1) 68%, #7c3aed));
  border-color: color-mix(in srgb, var(--accent, #6366f1) 70%, transparent);
  color: var(--accent-fg, #ffffff);
  font-weight: 600;
  box-shadow: 0 5px 14px -4px color-mix(in srgb, var(--accent, #6366f1) 50%, transparent);
}
.ai-overlay__btn--primary:hover:not(:disabled) {
  filter: brightness(1.06);
  transform: translateY(-0.5px);
}
.ai-overlay__kbd {
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  opacity: 0.75;
}

@media (max-width: 640px) {
  .ai-overlay__backdrop {
    align-items: center;
    padding: max(12px, env(safe-area-inset-top, 12px), var(--android-safe-top, 12px)) 10px max(12px, env(safe-area-inset-bottom, 12px));
  }
  .ai-overlay {
    width: min(100%, calc(100vw - 20px));
    max-width: calc(100vw - 20px);
    max-height: 86dvh;
    border-radius: 18px;
  }
  .ai-overlay__head {
    padding: 12px 14px;
  }
  .ai-overlay__close {
    width: 34px;
    height: 34px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 999px;
  }
  .ai-overlay__picker {
    padding: 12px 14px 16px;
    gap: 10px;
  }
  .ai-overlay__action {
    min-height: 36px;
    padding: 7px 14px;
    font-size: 13px;
  }
  .ai-overlay__tone-chip {
    min-height: 34px;
    padding: 6px 12px;
    font-size: 12.5px;
  }
  .ai-overlay__columns {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
  .ai-overlay__col {
    min-height: 110px;
  }
  .ai-overlay__buttons {
    flex-wrap: wrap;
    padding-bottom: 4px;
  }
  .ai-overlay__btn {
    min-height: 38px;
    padding: 8px 15px;
    font-size: 13px;
  }
  .ai-overlay__kbd {
    display: none;
  }
}

@media (max-height: 500px) {
  .ai-overlay__backdrop {
    align-items: center;
    padding: 8px 12px;
  }
  .ai-overlay {
    max-height: 92dvh;
  }
}

.ai-overlay-pop-enter-active {
  transition: opacity 0.22s ease;
}
.ai-overlay-pop-leave-active {
  transition: opacity 0.16s ease;
}
.ai-overlay-pop-enter-active .ai-overlay {
  transition: transform 0.28s var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), opacity 0.22s ease;
}
.ai-overlay-pop-leave-active .ai-overlay {
  transition: transform 0.16s ease, opacity 0.16s ease;
}
.ai-overlay-pop-enter-from,
.ai-overlay-pop-leave-to {
  opacity: 0;
}
.ai-overlay-pop-enter-from .ai-overlay {
  opacity: 0;
  transform: translateY(10px) scale(0.975);
}
.ai-overlay-pop-leave-to .ai-overlay {
  opacity: 0;
  transform: translateY(6px) scale(0.985);
}

@keyframes aiOverlayChipIn {
  from {
    opacity: 0;
    transform: translateY(5px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes aiOverlayShimmer {
  0%, 100% {
    background-position: 0% 50%;
  }
  50% {
    background-position: 100% 50%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ai-overlay__action,
  .ai-overlay__banner--live {
    animation: none !important;
  }
  .ai-overlay-pop-enter-active,
  .ai-overlay-pop-leave-active,
  .ai-overlay-pop-enter-active .ai-overlay,
  .ai-overlay-pop-leave-active .ai-overlay,
  .ai-overlay__action,
  .ai-overlay__btn {
    transition-duration: 0.01ms !important;
  }
}
</style>

<style>
:root.narrow-viewport .ai-overlay__backdrop {
  align-items: center;
  padding: max(12px, env(safe-area-inset-top, 12px), var(--android-safe-top, 12px)) 10px max(12px, env(safe-area-inset-bottom, 12px));
}
:root.narrow-viewport .ai-overlay {
  width: min(100%, calc(100vw - 20px));
  max-width: calc(100vw - 20px);
  max-height: 86dvh;
  border-radius: 18px;
}
:root.narrow-viewport .ai-overlay .ai-overlay__head {
  padding: 12px 14px;
}
:root.narrow-viewport .ai-overlay .ai-overlay__close {
  width: 34px;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
}
:root.narrow-viewport .ai-overlay .ai-overlay__picker {
  padding: 12px 14px 16px;
  gap: 10px;
}
:root.narrow-viewport .ai-overlay .ai-overlay__action {
  min-height: 36px;
  padding: 7px 14px;
  font-size: 13px;
}
:root.narrow-viewport .ai-overlay .ai-overlay__tone-chip {
  min-height: 34px;
  padding: 6px 12px;
  font-size: 12.5px;
}
:root.narrow-viewport .ai-overlay .ai-overlay__columns {
  grid-template-columns: 1fr;
  overflow-y: auto;
}
:root.narrow-viewport .ai-overlay .ai-overlay__col {
  min-height: 110px;
}
:root.narrow-viewport .ai-overlay .ai-overlay__buttons {
  flex-wrap: wrap;
  padding-bottom: 4px;
}
:root.narrow-viewport .ai-overlay .ai-overlay__btn {
  min-height: 38px;
  padding: 8px 15px;
  font-size: 13px;
}
:root.narrow-viewport .ai-overlay .ai-overlay__kbd {
  display: none;
}
</style>
