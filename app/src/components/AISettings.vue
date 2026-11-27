<script setup lang="ts">
/**
 * AISettings — settings sub-section for v2.0 F4 (BYOK AI rewrite).
 *
 * Designed to be embedded inside SettingsPanel.vue (the parent will mount
 * it inline, this file does not modify the panel directly). Exposes:
 *   - "Enable AI features" toggle
 *   - Provider dropdown (OpenAI / Anthropic / Ollama)
 *   - Model + base URL fields
 *   - API key field with "Save to keychain" / "Clear key" buttons
 *
 * Keys are stored in the OS keychain via the `ai_set_key` Tauri command;
 * we only display the presence of a key, never the key itself.
 */

import { computed, onMounted, ref, watch } from 'vue';
// Migration note (F4 commands-facade sweep): this component used to alias
// `safeInvoke` as `invoke`, so every command error was silently swallowed and
// non-Tauri environments resolved `undefined`. All call sites below own a
// try/catch (they render the error into diagnosisMap / fetchStateMap /
// addError), so the strict wrappers in lib/commands keep the exact same
// observable UX inside the Tauri shell — the swallowing now happens in those
// handlers, one level up, instead of inside the bridge. Outside the shell the
// strict wrapper reproduces a raw `invoke` rejection, which is what the
// `__TAURI_INTERNALS__` dev-preview fallback branches (e.g. in
// onFetchModelsForProfile) were originally written against.
import {
  aiClearKey,
  aiHasKey,
  aiListModels,
  aiSetKey,
  aiVerifyKey,
  agentListRuns,
  mcpTestServer,
  ollamaDetect,
  openOllamaInstallPage,
  readNote,
} from '../lib/commands';
import {
  ACTIONS,
  providerById,
  providerModelIds,
  type ProviderId,
} from '../lib/ai-providers';
import {
  AGENT_SYSTEM_TEMPLATE_ID,
  defaultPromptText,
  isPromptCustomized,
  promptLang,
  type PromptLang,
} from '../lib/prompt-templates';
import ProviderSelect from './ProviderSelect.vue';
import { useSettingsStore, type AIProviderProfile, type AgentMcpServer } from '../stores/settings';
import { useWorkspaceStore } from '../stores/workspace';
import { useTabsStore } from '../stores/tabs';
import { useToastsStore } from '../stores/toasts';
import { useI18n } from '../i18n';
import { isMacOS } from '../lib/platform';
import { formatEnvText, parseEnvTextDetailed } from '../lib/mcp-env';

const settingsStore = useSettingsStore();
const workspaceStore = useWorkspaceStore();
const tabsStore = useTabsStore();
const toasts = useToastsStore();
const isMac = isMacOS();

// ---------------------------------------------------------------------------
// Ollama detect state (v4.0 Pillar 5)
// ---------------------------------------------------------------------------

interface OllamaDetection {
  ok: boolean;
  version?: string | null;
  models: string[];
}

const { t } = useI18n();

const props = defineProps<{
  enabled: boolean;
  provider: ProviderId;
  model: string;
  baseUrl: string;
}>();

const emit = defineEmits<{
  (e: 'update:enabled', v: boolean): void;
  (e: 'update:provider', v: ProviderId): void;
  (e: 'update:model', v: string): void;
  (e: 'update:baseUrl', v: string): void;
}>();

// ---------------------------------------------------------------------------
// Model probe interface
// ---------------------------------------------------------------------------

interface ModelProbe {
  ok: boolean;
  models: string[];
  url: string;
  error?: string | null;
}

// ---------------------------------------------------------------------------
// Multi-provider key presence & diagnostics
// ---------------------------------------------------------------------------

const hasKey = ref<Record<string, boolean>>({});
const profileKeyInputs = ref<Record<string, string>>({});
const profileKeySaving = ref<Record<string, boolean>>({});
const editingProfileId = ref<string | null>(null);

interface DiagnosisState {
  loading: boolean;
  ok?: boolean;
  latency?: number;
  msg?: string;
}
const diagnosisMap = ref<Record<string, DiagnosisState>>({});

interface FetchState {
  loading: boolean;
  models: string[];
  msg?: string;
  error?: string;
}
const fetchStateMap = ref<Record<string, FetchState>>({});
const profileNewModelInput = ref<Record<string, string>>({});

async function refreshProfileHasKey(profileId: string, provider: string): Promise<boolean> {
  let ok = false;
  try {
    // The profile id IS the keychain slot. `keyId` is passed alongside so the
    // backend's slot resolution is explicit rather than inferred, and the
    // provider-named lookup stays only as a legacy fallback for keys saved
    // before profiles owned their credentials.
    ok = await aiHasKey(profileId, profileId);
    if (!ok && profileId !== provider) {
      ok = await aiHasKey(provider);
    }
  } catch {
    ok = false;
  }
  hasKey.value[profileId] = ok;
  return ok;
}

async function refreshAllKeys(): Promise<void> {
  for (const p of settingsStore.aiProfiles) {
    void refreshProfileHasKey(p.id, p.provider);
  }
}

async function onDiagnoseProfile(profile: AIProviderProfile): Promise<void> {
  diagnosisMap.value[profile.id] = { loading: true };
  const startTime = Date.now();
  try {
    const cfg = providerById(profile.provider);
    const key = (profileKeyInputs.value[profile.id] || '').trim() || null;
    const res = await aiVerifyKey({
      provider: profile.provider,
      key,
      apiFormat: cfg?.apiFormat || 'openai',
      baseUrl: profile.baseUrl || cfg?.defaultBaseUrl || null,
      model: profile.selectedModel || profile.models[0] || cfg?.defaultModel || null,
      keyId: profile.id,
    });
    const latency = Date.now() - startTime;
    diagnosisMap.value[profile.id] = {
      loading: false,
      ok: true,
      latency,
      msg: res || t('ai.diagnoseSuccess', { latency }),
    };
  } catch (err) {
    const latency = Date.now() - startTime;
    diagnosisMap.value[profile.id] = {
      loading: false,
      ok: false,
      latency,
      msg: String(err),
    };
  }
}

async function onSaveKeyForProfile(profile: AIProviderProfile): Promise<void> {
  const key = (profileKeyInputs.value[profile.id] || '').trim();
  if (!key) return;
  profileKeySaving.value[profile.id] = true;
  try {
    const cfg = providerById(profile.provider);
    await aiVerifyKey({
      provider: profile.provider,
      key,
      apiFormat: cfg?.apiFormat || 'openai',
      baseUrl: profile.baseUrl || cfg?.defaultBaseUrl || null,
      model: profile.selectedModel || profile.models[0] || cfg?.defaultModel || null,
      keyId: profile.id,
    });
    await aiSetKey(profile.id, profile.id, key);
    profileKeyInputs.value[profile.id] = '';
    await refreshProfileHasKey(profile.id, profile.provider);
    diagnosisMap.value[profile.id] = {
      loading: false,
      ok: true,
      msg: '密钥验证成功并已安全存入系统钥匙串',
    };
  } catch (err) {
    diagnosisMap.value[profile.id] = {
      loading: false,
      ok: false,
      msg: t('ai.verifyFailed') + ': ' + String(err),
    };
  } finally {
    profileKeySaving.value[profile.id] = false;
  }
}

async function onClearKeyForProfile(profile: AIProviderProfile): Promise<void> {
  profileKeySaving.value[profile.id] = true;
  try {
    await aiClearKey(profile.id, profile.id);
    if (profile.id !== profile.provider) {
      await aiClearKey(profile.provider);
    }
    await refreshProfileHasKey(profile.id, profile.provider);
    diagnosisMap.value[profile.id] = {
      loading: false,
      ok: true,
      msg: t('ai.keyCleared'),
    };
  } catch (err) {
    diagnosisMap.value[profile.id] = {
      loading: false,
      ok: false,
      msg: String(err),
    };
  } finally {
    profileKeySaving.value[profile.id] = false;
  }
}

async function onFetchModelsForProfile(profile: AIProviderProfile): Promise<void> {
  fetchStateMap.value[profile.id] = { loading: true, models: [] };
  try {
    const cfg = providerById(profile.provider);
    const key = (profileKeyInputs.value[profile.id] || '').trim() || null;
    let p: ModelProbe;
    try {
      p = await aiListModels<ModelProbe>({
        provider: profile.provider,
        baseUrl: profile.baseUrl || cfg?.defaultBaseUrl || null,
        key,
        keyId: profile.id,
      });
    } catch (invErr) {
      if (typeof window !== 'undefined' && !(window as any).__TAURI_INTERNALS__) {
        p = {
          ok: true,
          models: profile.provider === 'gemini'
            ? ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash']
            : ['gpt-5.6', 'gpt-5.4-mini', 'gpt-4o'],
          url: profile.baseUrl || 'http://localhost:preview',
        };
      } else {
        throw invErr;
      }
    }

    if (p.ok && p.models && p.models.length > 0) {
      fetchStateMap.value[profile.id] = {
        loading: false,
        models: p.models,
        msg: t('ai.fetchModelsSuccess', { n: p.models.length }),
      };
    } else if (p.error) {
      fetchStateMap.value[profile.id] = {
        loading: false,
        models: [],
        error: `${t('ai.fetchModelsFailed')}: ${p.error}`,
      };
    } else {
      fetchStateMap.value[profile.id] = {
        loading: false,
        models: [],
        error: `${t('ai.fetchModelsFailed')}: 未返回可用模型`,
      };
    }
  } catch (e) {
    fetchStateMap.value[profile.id] = {
      loading: false,
      models: [],
      error: `${t('ai.fetchModelsFailed')}: ${String(e)}`,
    };
  }
}

function onImportAllFetchedModels(profile: AIProviderProfile): void {
  const fs = fetchStateMap.value[profile.id];
  if (!fs || !fs.models.length) return;
  for (const m of fs.models) {
    settingsStore.addModelToProfile(profile.id, m);
  }
}

function onImportSingleFetchedModel(profile: AIProviderProfile, modelId: string): void {
  settingsStore.addModelToProfile(profile.id, modelId);
}

function onAddCustomModel(profile: AIProviderProfile): void {
  const input = (profileNewModelInput.value[profile.id] || '').trim();
  if (!input) return;
  settingsStore.addModelToProfile(profile.id, input);
  profileNewModelInput.value[profile.id] = '';
}

function onAddPresetModel(profile: AIProviderProfile, modelId: string): void {
  settingsStore.addModelToProfile(profile.id, modelId);
}

function onRemoveModel(profile: AIProviderProfile, modelId: string): void {
  settingsStore.removeModelFromProfile(profile.id, modelId);
}

function onSetDefaultModel(profile: AIProviderProfile, modelId: string): void {
  settingsStore.setProfileSelectedModel(profile.id, modelId);
}

function onDeleteProfile(profile: AIProviderProfile): void {
  if (confirm(t('ai.deleteProviderConfirm', { name: profile.name }))) {
    settingsStore.removeAiProfile(profile.id);
  }
}

function getHintModelsForProvider(providerId: ProviderId): string[] {
  // Structured ids only — no string parsing. See `providerModelIds`.
  return providerModelIds(providerId);
}

// ---------------------------------------------------------------------------
// Add Provider Modal State & Actions
// ---------------------------------------------------------------------------

const showAddModal = ref(false);
const newProviderTemplate = ref<ProviderId>('openai-compat');
const newProviderName = ref('自定义 (OpenAI 兼容)');
const newProviderBaseUrl = ref('');
const newProviderKey = ref('');
const newProviderModels = ref<string[]>([]);
const newProviderModelInput = ref('');
const addingProvider = ref(false);
const fetchingModalModels = ref(false);
const addError = ref('');

function openAddProviderModal(): void {
  newProviderTemplate.value = 'openai-compat';
  const cfg = providerById('openai-compat');
  newProviderName.value = cfg?.label || '自定义 (OpenAI 兼容)';
  newProviderBaseUrl.value = cfg?.defaultBaseUrl || '';
  newProviderKey.value = '';
  newProviderModels.value = [];
  newProviderModelInput.value = '';
  addError.value = '';
  showAddModal.value = true;
}

function onAddModalTemplateChange(evOrId: Event | ProviderId): void {
  const sel = (typeof evOrId === 'string' ? evOrId : (evOrId.target as HTMLSelectElement).value) as ProviderId;
  newProviderTemplate.value = sel;
  const cfg = providerById(sel);
  newProviderName.value = cfg?.label || sel;
  newProviderBaseUrl.value = cfg?.defaultBaseUrl || '';
  newProviderModels.value = cfg?.defaultModel ? [cfg.defaultModel] : [];
  const hints = getHintModelsForProvider(sel);
  for (const h of hints) {
    if (!newProviderModels.value.includes(h)) newProviderModels.value.push(h);
  }
}

function addModelToNewProvider(): void {
  const m = newProviderModelInput.value.trim();
  if (!m) return;
  if (!newProviderModels.value.includes(m)) {
    newProviderModels.value.push(m);
  }
  newProviderModelInput.value = '';
}

function removeModelFromNewProvider(m: string): void {
  newProviderModels.value = newProviderModels.value.filter((x) => x !== m);
}

async function fetchModelsForNewModal(): Promise<void> {
  const cfg = providerById(newProviderTemplate.value);
  const baseUrl = newProviderBaseUrl.value.trim() || cfg?.defaultBaseUrl || null;
  const key = newProviderKey.value.trim();
  fetchingModalModels.value = true;
  addError.value = '';
  try {
    const probe = await aiListModels<ModelProbe>({
      provider: newProviderTemplate.value,
      baseUrl,
      key,
      keyId: null,
    });
    if (probe.ok && probe.models && probe.models.length > 0) {
      for (const m of probe.models) {
        if (!newProviderModels.value.includes(m)) {
          newProviderModels.value.push(m);
        }
      }
    } else {
      addError.value = probe.error || t('ai.fetchModelsNone') || '未获取到模型列表，请手动输入模型名称';
    }
  } catch (e) {
    addError.value = `${t('ai.fetchModelsFailed') || '获取失败'}: ${e}`;
  } finally {
    fetchingModalModels.value = false;
  }
}

async function confirmAddProvider(): Promise<void> {
  const pendingInput = newProviderModelInput.value.trim();
  if (pendingInput && !newProviderModels.value.includes(pendingInput)) {
    newProviderModels.value.push(pendingInput);
    newProviderModelInput.value = '';
  }
  const name = newProviderName.value.trim() || newProviderTemplate.value;
  const cfg = providerById(newProviderTemplate.value);
  const fallbackModel = cfg?.defaultModel?.trim() || '';
  const models =
    newProviderModels.value.length > 0
      ? [...newProviderModels.value]
      : fallbackModel
        ? [fallbackModel]
        : [];
  if (models.length === 0) {
    addError.value = t('ai.needModelBeforeSave');
    return;
  }
  addingProvider.value = true;
  addError.value = '';
  try {
    const profile = settingsStore.addAiProfile({
      provider: newProviderTemplate.value,
      name,
      baseUrl: newProviderBaseUrl.value.trim() || undefined,
      models,
      selectedModel: models[0],
      enabled: true,
    });

    if (newProviderKey.value.trim()) {
      await aiSetKey(profile.id, profile.id, newProviderKey.value.trim());
      await refreshProfileHasKey(profile.id, profile.provider);
    }
    showAddModal.value = false;
  } catch (e) {
    addError.value = String(e);
  } finally {
    addingProvider.value = false;
  }
}

// ---------------------------------------------------------------------------
// Ollama detection cache (v4.0 Pillar 5)
//
// We keep the last result + timestamp in module scope so flipping the
// provider dropdown back to Ollama within 30s reuses the cached probe
// rather than re-hitting the server. AISettings is mounted/unmounted as the
// user opens / closes the Settings panel, but the cache outlives that.
//
// v4.11.18: the cache is keyed by base URL. Detection used to ignore the
// Base URL field entirely and always probe localhost, so anyone running
// Ollama on another machine got a permanent "not detected" even though
// chat itself worked against their LAN address.
// ---------------------------------------------------------------------------

let cachedDetection: OllamaDetection | null = null;
let cachedDetectionAt = 0;
let cachedDetectionUrl = '';
const DETECT_TTL_MS = 30_000;

/** The address we're probing, for the status pill and the error hint. */
const probeUrl = computed(() => {
  const ollamaProfile = settingsStore.aiProfiles.find((p) => p.provider === 'ollama');
  return (ollamaProfile?.baseUrl || props.baseUrl || '').trim() || 'http://localhost:11434';
});

/** A remote server can't be fixed by installing Ollama locally, so the
 *  not-detected branch offers a reachability hint instead of that CTA. */
const probeIsRemote = computed(() => {
  const host = probeUrl.value.replace(/^[a-z]+:\/\//i, '').split('/')[0];
  const bare = host.startsWith('[')
    ? host.slice(1, host.indexOf(']'))
    : host.split(':')[0];
  return !['localhost', '127.0.0.1', '::1', '0.0.0.0', ''].includes(bare);
});

const detection = ref<OllamaDetection | null>(null);
const detecting = ref(false);

async function detectOllama(force = false): Promise<void> {
  const url = probeUrl.value;
  if (
    !force
    && cachedDetection
    && cachedDetectionUrl === url
    && Date.now() - cachedDetectionAt < DETECT_TTL_MS
  ) {
    detection.value = cachedDetection;
    return;
  }
  detecting.value = true;
  try {
    const d = await ollamaDetect<OllamaDetection>({ baseUrl: url });
    if (probeUrl.value !== url) return;
    detection.value = d;
    cachedDetection = d;
    cachedDetectionUrl = url;
    cachedDetectionAt = Date.now();
  } catch {
    if (probeUrl.value !== url) return;
    const fallback: OllamaDetection = { ok: false, models: [] };
    detection.value = fallback;
    cachedDetection = fallback;
    cachedDetectionUrl = url;
    cachedDetectionAt = Date.now();
  } finally {
    detecting.value = false;
  }
}

async function openInstallPage(): Promise<void> {
  try {
    await openOllamaInstallPage();
  } catch (e) {
    console.error('failed to open ollama install page', e);
  }
}

// ---------------------------------------------------------------------------
// v4.0 — Agent settings: allow-write toggle, tool_loop_cap, recent runs.
// ---------------------------------------------------------------------------

interface AgentRunMeta {
  run_id: string;
  kind: 'panel' | 'recipe';
  started_at: number;
  ended_at: number | null;
  status: string;
  workspace?: string;
  provider?: string;
  model?: string;
  recipe?: { name: string } | null;
  tokens?: { input?: number; output?: number };
  cost_usd_estimate?: number;
  _dir?: string;
  _run_md?: string;
}

const recentRuns = ref<AgentRunMeta[]>([]);
const runsLoading = ref(false);

function reopenWizard(): void {
  settingsStore.resetAgentWizard();
  window.dispatchEvent(new CustomEvent('solomd:open-agent-wizard'));
}

async function refreshRuns(): Promise<void> {
  const ws = workspaceStore.currentFolder;
  if (!ws) {
    recentRuns.value = [];
    return;
  }
  runsLoading.value = true;
  try {
    recentRuns.value = await agentListRuns<AgentRunMeta[]>(ws);
  } catch (e) {
    console.warn('failed to load agent runs', e);
    recentRuns.value = [];
  } finally {
    runsLoading.value = false;
  }
}

watch(
  () => workspaceStore.currentFolder,
  () => void refreshRuns(),
);

function fmtRunStartedAt(secs: number): string {
  if (!secs) return '?';
  try {
    const d = new Date(secs * 1000);
    return d.toLocaleString();
  } catch {
    return String(secs);
  }
}

function fmtRunUsage(r: AgentRunMeta): string {
  const tin = r.tokens?.input ?? 0;
  const tout = r.tokens?.output ?? 0;
  const cost = r.cost_usd_estimate ?? 0;
  if (tin === 0 && tout === 0 && cost === 0) return '';
  const fmtTokens = (n: number) =>
    n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
  const parts: string[] = [];
  if (tin || tout) parts.push(`${fmtTokens(tin)} in · ${fmtTokens(tout)} out`);
  if (cost > 0) parts.push(`$${cost.toFixed(4)}`);
  return parts.join(' · ');
}

async function openRunMd(run: AgentRunMeta): Promise<void> {
  if (!run._run_md) return;
  try {
    const result = await readNote(run._run_md);
    tabsStore.openFromDisk({
      filePath: run._run_md,
      content: result.content,
      encoding: result.encoding,
      language: 'markdown',
      hadBom: result.had_bom,
    });
  } catch (e) {
    console.error('failed to open run.md', e);
  }
}

onMounted(() => {
  void refreshAllKeys();
  void refreshRuns();
  const hasOllama = settingsStore.aiProfiles.some((p) => p.provider === 'ollama');
  if (hasOllama) void detectOllama(false);
});

watch(
  () => settingsStore.aiProfiles,
  () => {
    void refreshAllKeys();
  },
  { deep: true },
);
// --- Agent MCP servers (v1.x MCP client) -------------------------------------
// The Rust side (mcp_client.rs) spawns one stdio process per registered
// server, lists its tools under namespaced names, and routes calls back.
// args render as one space-separated input; argv items with spaces are not
// supported in this minimal editor.
interface McpTestState { ok: boolean; message: string; testing: boolean }
const mcpTestState = ref<Record<string, McpTestState>>({});
const mcpArgsText = ref<Record<string, string>>({});

watch(
  () => settingsStore.agentMcpServers,
  (servers) => {
    for (const s of servers) {
      if (!(s.id in mcpArgsText.value)) {
        mcpArgsText.value[s.id] = s.args.join(' ');
      }
    }
  },
  { immediate: true },
);

function argsTextFor(id: string): string {
  return mcpArgsText.value[id] ?? '';
}

function onArgsInput(id: string, value: string) {
  mcpArgsText.value[id] = value;
  settingsStore.updateAgentMcpServer(id, { args: value.split(/\s+/).filter(Boolean) });
}

/** Serialize the header record to the one-line `Key: Value; Key2: Value2`
 *  editor format (order preserved). */
function headersTextFor(id: string): string {
  const h = settingsStore.agentMcpServers.find((s) => s.id === id)?.headers;
  if (!h) return '';
  return Object.entries(h)
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
}

/** C21 — parse result that also counts dropped segments, so the UI can
 *  tell the user what silently used to vanish. Blank segments (leftover
 *  `;;` padding) are not counted. */
interface ParsedHeadersText {
  headers: Record<string, string>;
  dropped: number;
}

/** Parse the one-line header editor format (`Key: Value; Key2: Value2`)
 *  into a record plus a dropped count. Entries without a colon (or with
 *  an empty key/value) are dropped. */
function parseHeadersTextDetailed(text: string): ParsedHeadersText {
  const headers: Record<string, string> = {};
  let dropped = 0;
  for (const part of text.split(';')) {
    const idx = part.indexOf(':');
    const k = idx > 0 ? part.slice(0, idx).trim() : '';
    const v = idx > 0 ? part.slice(idx + 1).trim() : '';
    if (k && v) headers[k] = v;
    else if (part.trim()) dropped++;
  }
  return { headers, dropped };
}

/** C21 — shared follow-up for the env/headers editors: commit the parsed
 *  record and, when at least one entry was dropped for bad formatting,
 *  say so once instead of silently losing it. */
function commitMcpParsed(
  id: string,
  parsed: { record: Record<string, string>; dropped: number },
  kind: 'env' | 'headers',
) {
  if (kind === 'env') {
    settingsStore.updateAgentMcpServer(id, { env: parsed.record });
    if (parsed.dropped >= 1) toasts.warning(t('agentSettings.mcpEnvDroppedLines', { n: parsed.dropped }));
  } else {
    settingsStore.updateAgentMcpServer(id, { headers: parsed.record });
    if (parsed.dropped >= 1) toasts.warning(t('agentSettings.mcpHeadersDroppedEntries', { n: parsed.dropped }));
  }
}

function onEnvInput(id: string, value: string) {
  const { env, dropped } = parseEnvTextDetailed(value);
  commitMcpParsed(id, { record: env, dropped }, 'env');
}

function onHeadersInput(id: string, value: string) {
  const { headers, dropped } = parseHeadersTextDetailed(value);
  commitMcpParsed(id, { record: headers, dropped }, 'headers');
}

/** Serialize the env record to the one `KEY=value` per line textarea
 *  format. Parsing back lives in lib/mcp-env.ts (unit-tested). */
function envTextFor(id: string): string {
  return formatEnvText(settingsStore.agentMcpServers.find((s) => s.id === id)?.env);
}

function slugifyMcpId(v: string): string {
  return v
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
}

async function testMcpServer(s: AgentMcpServer) {
  mcpTestState.value[s.id] = { ok: false, message: '', testing: true };
  try {
    const tools = await mcpTestServer<string[]>({
      id: s.id,
      command: s.command.trim(),
      args: s.args,
      env: s.env ?? {},
      enabled: true,
      timeout_secs: s.timeout_secs ?? null,
      url: s.url ?? null,
      headers: s.headers ?? {},
    });
    mcpTestState.value[s.id] = { ok: true, message: String(tools.length), testing: false };
  } catch (e) {
    // C21 — a raw provider error alone gave no starting point; lead with
    // the common causes, then append the original error string.
    mcpTestState.value[s.id] = {
      ok: false,
      message: t('agentSettings.mcpTestFailHint', { error: String(e) }),
      testing: false,
    };
  }
}

// ---------------------------------------------------------------------------
// S21 — Agent prompt templates (user-overridable)
// ---------------------------------------------------------------------------

/** Non-custom rewrite actions — each has an overridable instruction in
 *  prompt-templates.ts; the custom action takes free-form input at use time. */
const rewriteActions = ACTIONS.filter((a) => !a.custom);

/** Which template the editor is showing. */
const selectedPromptId = ref<string>(AGENT_SYSTEM_TEMPLATE_ID);
/** Which language slot is being edited. Starts on the slot the UI language
 *  maps to; the toggle lets a user edit the other slot without switching UI. */
const promptLangSlot = ref<PromptLang>(promptLang(settingsStore.language));

const promptDefaultPreview = computed(() =>
  defaultPromptText(selectedPromptId.value, promptLangSlot.value),
);
const currentPromptOverride = computed(
  () => settingsStore.agentPromptOverrides[selectedPromptId.value]?.[promptLangSlot.value] ?? '',
);
const promptIsCustomized = computed(() =>
  isPromptCustomized(settingsStore.agentPromptOverrides, selectedPromptId.value),
);

function onPromptOverrideInput(e: Event): void {
  settingsStore.setAgentPromptOverride(
    selectedPromptId.value,
    promptLangSlot.value,
    (e.target as HTMLTextAreaElement).value,
  );
}
function resetPromptTemplate(): void {
  settingsStore.resetAgentPromptOverride(selectedPromptId.value);
}
function resetAllPromptTemplates(): void {
  settingsStore.resetAllAgentPromptOverrides();
}

</script>

<template>
  <section class="ai-settings">
    <!-- ① 全局 AI 模型与多服务商配置 -->
    <div class="ai-settings__card">
      <div class="ai-settings__card-header-row">
        <div class="ai-settings__card-info">
          <h3 class="ai-settings__heading">{{ t('ai.providerProfilesHeading') }}</h3>
          <p class="ai-settings__desc">{{ t('ai.providerProfilesDesc') }}</p>
        </div>

        <div class="ai-settings__header-actions">
          <button
            type="button"
            class="ai-settings__btn ai-settings__btn--primary ai-settings__btn--sm"
            @click="openAddProviderModal"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <line x1="12" y1="5" x2="12" y2="19"></line>
              <line x1="5" y1="12" x2="19" y2="12"></line>
            </svg>
            {{ t('ai.addProvider') }}
          </button>

          <span class="ai-settings__v-divider" />

          <label class="ai-settings__switch-combo" :title="t('ai.enableHint')">
            <span class="ai-settings__switch-text">{{ t('ai.enable') }}</span>
            <input
              type="checkbox"
              :checked="enabled"
              @change="emit('update:enabled', ($event.target as HTMLInputElement).checked)"
            />
          </label>
        </div>
      </div>

      <!-- Multi-provider profiles list -->
      <div class="ai-settings__profiles-list" :class="{ 'is-disabled': !enabled }">
        <div
          v-for="profile in settingsStore.aiProfiles"
          :key="profile.id"
          class="ai-settings__profile-card"
          :class="{ 'is-active': profile.id === settingsStore.activeProfileId }"
        >
          <!-- Top Row: Profile Header & Actions -->
          <div class="ai-settings__profile-header">
            <div class="ai-settings__profile-meta">
              <span
                v-if="profile.id === settingsStore.activeProfileId"
                class="ai-settings__badge ai-settings__badge--active"
              >
                {{ t('ai.activeProfile') }}
              </span>
              <button
                v-else
                type="button"
                class="ai-settings__btn ai-settings__btn--xs"
                @click="settingsStore.setActiveProfile(profile.id)"
              >
                {{ t('ai.setActiveProfile') }}
              </button>

              <h4 class="ai-settings__profile-title">{{ profile.name }}</h4>
              <span class="ai-settings__profile-tag">{{ profile.provider }}</span>
            </div>

            <div class="ai-settings__profile-actions">
              <!-- Diagnose button -->
              <button
                type="button"
                class="ai-settings__btn ai-settings__btn--xs ai-settings__btn--diag"
                :disabled="diagnosisMap[profile.id]?.loading"
                :title="t('ai.diagnoseConnection')"
                @click="onDiagnoseProfile(profile)"
              >
                <svg v-if="diagnosisMap[profile.id]?.loading" class="ai-settings__spin" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                  <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
                </svg>
                <svg v-else width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="2"/>
                  <path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"/>
                </svg>
                <span>{{ diagnosisMap[profile.id]?.loading ? t('ai.verifying') : t('ai.diagnoseConnection') }}</span>
              </button>

              <!-- Edit toggle button -->
              <button
                type="button"
                class="ai-settings__btn ai-settings__btn--xs ai-settings__btn--edit"
                :class="{ 'is-active': editingProfileId === profile.id }"
                @click="editingProfileId = editingProfileId === profile.id ? null : profile.id"
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>
                </svg>
                <span>{{ editingProfileId === profile.id ? (t('ai.cancel') || '收起') : t('ai.editProfile') }}</span>
              </button>

              <!-- Delete button -->
              <button
                v-if="settingsStore.aiProfiles.length > 1"
                type="button"
                class="ai-settings__btn ai-settings__btn--xs ai-settings__btn--danger"
                :title="t('ai.deleteProfile')"
                @click="onDeleteProfile(profile)"
              >
                {{ t('ai.deleteProfile') }}
              </button>
            </div>
          </div>

          <!-- Diagnostic Result Bar if present -->
          <div v-if="diagnosisMap[profile.id]" class="ai-settings__profile-diag">
            <span
              class="ai-settings__pill"
              :class="diagnosisMap[profile.id].ok ? 'ai-settings__pill--ok' : 'ai-settings__pill--err'"
            >
              {{ diagnosisMap[profile.id].ok ? '正常' : '异常' }}
              <template v-if="diagnosisMap[profile.id].latency">
                ({{ diagnosisMap[profile.id].latency }}ms)
              </template>
            </span>
            <span class="ai-settings__diag-msg">{{ diagnosisMap[profile.id].msg }}</span>
          </div>

          <!-- Quick Info (BaseUrl & Key presence) -->
          <div class="ai-settings__profile-quick-info">
            <span class="ai-settings__info-item">
              <span class="ai-settings__info-label">Base URL:</span>
              <code
                class="ai-settings__info-code"
                :title="profile.baseUrl || providerById(profile.provider)?.defaultBaseUrl || '默认'"
              >{{ profile.baseUrl || providerById(profile.provider)?.defaultBaseUrl || '默认' }}</code>
            </span>
            <span v-if="profile.provider !== 'ollama' && profile.provider !== 'openai-compat'" class="ai-settings__info-item">
              <span class="ai-settings__info-label">密钥:</span>
              <span v-if="hasKey[profile.id]" class="ai-settings__pill ai-settings__pill--ok">已保存</span>
              <span v-else class="ai-settings__pill ai-settings__pill--warn">未配置</span>
            </span>
          </div>

          <!-- Collapsible Edit Drawer -->
          <div v-if="editingProfileId === profile.id" class="ai-settings__profile-drawer">
            <div class="ai-settings__row">
              <label class="ai-settings__label">{{ t('ai.providerName') }}</label>
              <input
                class="ai-settings__input"
                :value="profile.name"
                @change="settingsStore.updateAiProfile(profile.id, { name: ($event.target as HTMLInputElement).value })"
              />
            </div>

            <div class="ai-settings__row">
              <label class="ai-settings__label">{{ t('ai.baseUrl') }}</label>
              <input
                class="ai-settings__input"
                :value="profile.baseUrl || ''"
                :placeholder="providerById(profile.provider)?.defaultBaseUrl || 'https://api.example.com/v1'"
                @change="settingsStore.updateAiProfile(profile.id, { baseUrl: ($event.target as HTMLInputElement).value })"
              />
            </div>

            <div v-if="profile.provider !== 'ollama'" class="ai-settings__row">
              <label class="ai-settings__label">{{ t('ai.apiKey') }}</label>
              <div class="ai-settings__keyrow">
                <input
                  v-model="profileKeyInputs[profile.id]"
                  type="password"
                  class="ai-settings__input"
                  :placeholder="hasKey[profile.id] ? t('ai.keyStored') : t('ai.keyPlaceholder')"
                  autocomplete="off"
                />
                <button
                  type="button"
                  class="ai-settings__btn ai-settings__btn--primary"
                  :disabled="profileKeySaving[profile.id] || !profileKeyInputs[profile.id]?.trim()"
                  @click="onSaveKeyForProfile(profile)"
                >
                  {{ t('ai.saveKey') }}
                </button>
                <button
                  type="button"
                  class="ai-settings__btn"
                  :disabled="profileKeySaving[profile.id] || !hasKey[profile.id]"
                  @click="onClearKeyForProfile(profile)"
                >
                  {{ t('ai.clearKey') }}
                </button>
              </div>
            </div>

            <!-- Ollama specific controls in edit mode -->
            <div v-if="profile.provider === 'ollama'" class="ai-settings__ollama">
              <div class="ai-settings__ollama-row">
                <span v-if="!detection || detecting" class="ai-settings__pill">{{ t('ai.verifying') }}</span>
                <span v-else-if="detection.ok" class="ai-settings__pill ai-settings__pill--ok">
                  {{ t('ai.ollama.detected', { n: detection.models.length }) }}
                </span>
                <span v-else class="ai-settings__pill ai-settings__pill--err">{{ t('ai.ollama.notDetected') }}</span>
                <button type="button" class="ai-settings__btn ai-settings__btn--xs" :disabled="detecting" @click="detectOllama(true)">
                  {{ t('ai.ollama.refresh') }}
                </button>
                <button v-if="detection && !detection.ok && !probeIsRemote" type="button" class="ai-settings__btn ai-settings__btn--xs ai-settings__btn--primary" @click="openInstallPage">
                  {{ t('ai.ollama.install') }}
                </button>
              </div>
            </div>
          </div>

          <!-- Configured Models List for this profile -->
          <div class="ai-settings__models-section">
            <div class="ai-settings__models-header">
              <span class="ai-settings__models-title">
                {{ t('ai.configuredModels') }}
                <span class="ai-settings__models-count">({{ profile.models.length }})</span>
              </span>
              <span class="ai-settings__models-hint">{{ t('ai.clickToSetDefault') }}</span>
            </div>

            <!-- Model chips -->
            <div class="ai-settings__models-chips">
              <div
                v-for="m in profile.models"
                :key="m"
                class="ai-settings__model-chip"
                :class="{ 'is-selected': m === profile.selectedModel }"
                :title="m === profile.selectedModel ? t('ai.currentDefaultModel') : t('ai.clickToSetDefault')"
                @click="onSetDefaultModel(profile, m)"
              >
                <span v-if="m === profile.selectedModel" class="ai-settings__model-default-dot">{{ t('ai.defaultModelBadge') }}</span>
                <span class="ai-settings__model-name">{{ m }}</span>
                <button
                  v-if="profile.models.length > 1"
                  type="button"
                  class="ai-settings__model-del"
                  :title="t('ai.deleteModel')"
                  @click.stop="onRemoveModel(profile, m)"
                >
                  ×
                </button>
              </div>
            </div>

            <!-- Add custom model input and Fetch online button -->
            <div class="ai-settings__model-add-bar">
              <div class="ai-settings__model-input-wrap">
                <input
                  v-model="profileNewModelInput[profile.id]"
                  class="ai-settings__input ai-settings__input--sm"
                  :placeholder="t('ai.customModelPlaceholder')"
                  @keydown.enter.prevent="onAddCustomModel(profile)"
                />
                <button
                  type="button"
                  class="ai-settings__btn ai-settings__btn--sm"
                  :disabled="!profileNewModelInput[profile.id]?.trim()"
                  @click="onAddCustomModel(profile)"
                >
                  {{ t('ai.addModel') }}
                </button>
              </div>

              <!-- Fetch Models Online Button -->
              <button
                type="button"
                class="ai-settings__btn ai-settings__btn--sm ai-settings__btn--fetch"
                :disabled="fetchStateMap[profile.id]?.loading"
                @click="onFetchModelsForProfile(profile)"
              >
                <svg v-if="fetchStateMap[profile.id]?.loading" class="ai-settings__spin" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                  <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
                </svg>
                <svg v-else width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                  <path d="M3 3v5h5"/>
                  <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/>
                  <path d="M16 21h5v-5"/>
                </svg>
                <span>{{ fetchStateMap[profile.id]?.loading ? t('ai.fetchingModels') : t('ai.fetchModels') }}</span>
              </button>
            </div>

            <!-- Preset Model Quick-Add Chips -->
            <div
              v-if="getHintModelsForProvider(profile.provider).filter((h) => !profile.models.includes(h)).length > 0"
              class="ai-settings__preset-quick-row"
            >
              <span class="ai-settings__preset-label">{{ t('ai.presetQuickAdd') }}:</span>
              <button
                v-for="hm in getHintModelsForProvider(profile.provider).filter((h) => !profile.models.includes(h))"
                :key="hm"
                type="button"
                class="ai-settings__hint-chip"
                @click="onAddPresetModel(profile, hm)"
              >
                {{ hm }}
              </button>
            </div>

            <!-- Fetched Models Dropdown / Drawer -->
            <div v-if="fetchStateMap[profile.id]" class="ai-settings__fetched-drawer">
              <div class="ai-settings__fetched-header">
                <span
                  class="ai-settings__pill"
                  :class="fetchStateMap[profile.id].error ? 'ai-settings__pill--err' : 'ai-settings__pill--ok'"
                >
                  {{ fetchStateMap[profile.id].error ? t('ai.fetchModelsFailed') : (fetchStateMap[profile.id].msg || t('ai.fetchModelsSuccess', { n: fetchStateMap[profile.id].models?.length || 0 })) }}
                </span>
                <button
                  v-if="fetchStateMap[profile.id].models?.length"
                  type="button"
                  class="ai-settings__btn ai-settings__btn--xs ai-settings__btn--primary"
                  @click="onImportAllFetchedModels(profile)"
                >
                  {{ t('ai.importAllFetched') }}
                </button>
              </div>
              <div v-if="fetchStateMap[profile.id].error" class="ai-settings__msg ai-settings__msg--err">
                {{ fetchStateMap[profile.id].error }}
              </div>
              <div v-else-if="fetchStateMap[profile.id].models?.length" class="ai-settings__fetched-chips">
                <button
                  v-for="fm in fetchStateMap[profile.id].models"
                  :key="fm"
                  type="button"
                  class="ai-settings__hint-chip"
                  :class="{ 'is-added': profile.models.includes(fm) }"
                  :disabled="profile.models.includes(fm)"
                  @click="onImportSingleFetchedModel(profile, fm)"
                >
                  {{ profile.models.includes(fm) ? fm + ' (已添加)' : fm }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Add Provider Modal Dialog -->
    <div v-if="showAddModal" class="ai-settings__modal-backdrop" @click.self="showAddModal = false">
      <div class="ai-settings__modal">
        <div class="ai-settings__modal-header">
          <h3 class="ai-settings__modal-title">{{ t('ai.addProviderModalTitle') }}</h3>
          <button type="button" class="ai-settings__modal-close" @click="showAddModal = false">×</button>
        </div>

        <div class="ai-settings__modal-body">
          <div class="ai-settings__row">
            <label class="ai-settings__label">{{ t('ai.providerType') }}</label>
            <ProviderSelect
              :model-value="newProviderTemplate"
              @update:model-value="onAddModalTemplateChange"
            />
          </div>

          <div class="ai-settings__row">
            <label class="ai-settings__label">{{ t('ai.providerName') }}</label>
            <input
              v-model="newProviderName"
              class="ai-settings__input"
              :placeholder="t('ai.providerNamePlaceholder')"
            />
          </div>

          <div class="ai-settings__row">
            <label class="ai-settings__label">{{ t('ai.baseUrl') }}</label>
            <input
              v-model="newProviderBaseUrl"
              class="ai-settings__input"
              :placeholder="providerById(newProviderTemplate)?.defaultBaseUrl || 'https://api.example.com/v1'"
            />
          </div>

          <div v-if="newProviderTemplate !== 'ollama'" class="ai-settings__row">
            <label class="ai-settings__label">{{ t('ai.apiKey') }}</label>
            <input
              v-model="newProviderKey"
              type="password"
              class="ai-settings__input"
              :placeholder="t('ai.keyPlaceholder')"
              autocomplete="off"
            />
          </div>

          <div class="ai-settings__row ai-settings__row--block">
            <label class="ai-settings__label">{{ t('ai.initialModels') }}</label>
            <div class="ai-settings__modal-models-wrap">
              <div class="ai-settings__modal-models-input-row">
                <input
                  v-model="newProviderModelInput"
                  class="ai-settings__input ai-settings__input--sm"
                  :placeholder="providerById(newProviderTemplate)?.modelHint || t('ai.modelPlaceholder')"
                  @keydown.enter.prevent="addModelToNewProvider"
                />
                <button
                  type="button"
                  class="ai-settings__btn ai-settings__btn--sm"
                  :disabled="!newProviderModelInput.trim()"
                  @click="addModelToNewProvider"
                >
                  {{ t('ai.addModel') }}
                </button>
                <button
                  type="button"
                  class="ai-settings__btn ai-settings__btn--sm"
                  :disabled="fetchingModalModels"
                  @click="fetchModelsForNewModal"
                  :title="t('ai.fetchModelsTooltip')"
                >
                  {{ fetchingModalModels ? '...' : t('ai.fetchModels') }}
                </button>
              </div>

              <div class="ai-settings__models-chips">
                <div
                  v-for="m in newProviderModels"
                  :key="m"
                  class="ai-settings__model-chip"
                >
                  <span class="ai-settings__model-name">{{ m }}</span>
                  <button
                    type="button"
                    class="ai-settings__model-del"
                    @click="removeModelFromNewProvider(m)"
                  >
                    ×
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div v-if="addError" class="ai-settings__msg ai-settings__msg--err">
            {{ addError }}
          </div>
        </div>

        <div class="ai-settings__modal-footer">
          <button type="button" class="ai-settings__btn" @click="showAddModal = false">
            {{ t('ai.cancel') }}
          </button>
          <button
            type="button"
            class="ai-settings__btn ai-settings__btn--primary"
            :disabled="addingProvider"
            @click="confirmAddProvider"
          >
            {{ addingProvider ? '保存中...' : t('ai.confirmAdd') }}
          </button>
        </div>
      </div>
    </div>

  <!-- ② 选中文本即时改写与悬浮工具栏 -->
  <label class="ai-settings__card ai-settings__card--row ai-settings__card--clickable">
    <div class="ai-settings__card-info">
      <div class="ai-settings__title-line">
        <span class="ai-settings__heading ai-settings__heading--sub">{{ t('ai.rewriteHeading') }}</span>
        <kbd class="ai-settings__kbd-badge">{{ isMac ? '⌘J' : 'Ctrl+J' }}</kbd>
      </div>
      <p class="ai-settings__desc">{{ t('ai.rewriteDesc') }}</p>
    </div>
    <div class="ai-settings__card-control">
      <input
        type="checkbox"
        :checked="settingsStore.showSelectionBubble"
        @change="settingsStore.toggleShowSelectionBubble()"
      />
    </div>
  </label>

  <!-- ③ 智能体（工具调用 + 写入权限） -->
  <div class="ai-settings__card">
    <!-- Row 1: 智能体权限与向导 -->
    <div class="ai-settings__card-header-row">
      <div class="ai-settings__card-info">
        <h3 class="ai-settings__heading">{{ t('agentSettings.heading') }}</h3>
        <p class="ai-settings__desc">{{ t('agentSettings.allowWriteHint') }}</p>
      </div>
      <div class="ai-settings__header-actions">
        <button
          type="button"
          class="ai-settings__btn ai-settings__btn--small"
          @click="reopenWizard"
        >
          {{ t('wizard.reopenBtn') }}
        </button>
        <span class="ai-settings__v-divider" />
        <label class="ai-settings__switch-combo" :title="t('agentSettings.allowWriteHint')">
          <span class="ai-settings__switch-text">{{ t('agentSettings.allowWrite') }}</span>
          <input
            type="checkbox"
            :checked="settingsStore.agentAllowWrite"
            @change="settingsStore.toggleAgentAllowWrite()"
          />
        </label>
      </div>
    </div>

    <!-- Row 2: 工具循环上限与运行记录 -->
    <div class="ai-settings__row-line">
      <div class="ai-settings__card-info">
        <label class="ai-settings__label font-medium" for="agent-loop-cap">{{ t('agentSettings.loopCap') }}</label>
        <p class="ai-settings__desc">{{ t('agentSettings.loopCapHint') }}</p>
      </div>
      <div class="ai-settings__header-actions">
        <input
          id="agent-loop-cap"
          type="number"
          min="1"
          max="20"
          step="1"
          :value="settingsStore.agentToolLoopCap"
          class="ai-settings__input ai-settings__input--narrow"
          @change="settingsStore.setAgentToolLoopCap(Number(($event.target as HTMLInputElement).value))"
        />
        <span class="ai-settings__v-divider" />
        <button
          v-if="workspaceStore.currentFolder"
          type="button"
          class="ai-settings__btn ai-settings__btn--refresh"
          :title="t('agentSettings.refresh')"
          @click="refreshRuns"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
            <path d="M3 3v5h5"/>
            <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/>
            <path d="M16 21h5v-5"/>
          </svg>
          {{ t('agentSettings.recentRuns') }} ({{ recentRuns.length }})
        </button>
      </div>
    </div>

    <!-- 运行记录列表（有记录时展开） -->
    <ul v-if="recentRuns.length" class="ai-settings__runs-list">
      <li v-for="r in recentRuns" :key="r.run_id" class="ai-settings__run">
        <button class="ai-settings__run-link" type="button" @click="openRunMd(r)">
          <code class="ai-settings__run-id">{{ r.run_id }}</code>
        </button>
        <span class="ai-settings__run-meta">
          <span :class="['ai-settings__run-pill', `ai-settings__run-pill--${r.status}`]">{{ r.status }}</span>
          <span class="ai-settings__run-kind">{{ r.kind }}</span>
          <span class="ai-settings__run-time">{{ fmtRunStartedAt(r.started_at) }}</span>
          <span v-if="fmtRunUsage(r)" class="ai-settings__run-usage">{{ fmtRunUsage(r) }}</span>
        </span>
      </li>
    </ul>

    <!-- Row 3: Agent MCP servers (v1.x MCP client) -->
    <div class="ai-settings__row-line">
      <div class="ai-settings__card-info">
        <label class="ai-settings__label font-medium">{{ t('agentSettings.mcpHeading') }}</label>
        <p class="ai-settings__desc">{{ t('agentSettings.mcpHint') }}</p>
      </div>
      <div class="ai-settings__header-actions">
        <label class="ai-settings__switch-combo" :title="t('agentSettings.mcpHint')">
          <span class="ai-settings__switch-text">{{ t('agentSettings.mcpEnable') }}</span>
          <input
            type="checkbox"
            :checked="settingsStore.agentMcpEnabled"
            @change="settingsStore.toggleAgentMcpEnabled()"
          />
        </label>
        <span class="ai-settings__v-divider" />
        <button
          type="button"
          class="ai-settings__btn ai-settings__btn--small"
          @click="settingsStore.addAgentMcpServer()"
        >
          + {{ t('agentSettings.mcpAdd') }}
        </button>
      </div>
    </div>
    <ul v-if="settingsStore.agentMcpEnabled && settingsStore.agentMcpServers.length" class="ai-settings__runs-list">
      <li v-for="s in settingsStore.agentMcpServers" :key="s.id" class="ai-settings__run ai-settings__mcp-row">
        <!-- C21: each field gets a persistent label (placeholders alone gave
             no clue once a value was filled in). -->
        <label class="ai-settings__mcp-field-wrap ai-settings__mcp-field--name">
          <span class="ai-settings__mcp-field-label">{{ t('agentSettings.mcpName') }}</span>
          <input
            class="ai-settings__input ai-settings__mcp-field"
            :value="s.id"
            :placeholder="t('agentSettings.mcpName')"
            spellcheck="false"
            @change="settingsStore.updateAgentMcpServer(s.id, { id: slugifyMcpId(($event.target as HTMLInputElement).value) || s.id })"
          />
        </label>
        <label class="ai-settings__mcp-field-wrap ai-settings__mcp-field--cmd">
          <span class="ai-settings__mcp-field-label">{{ t('agentSettings.mcpCommand') }}</span>
          <input
            class="ai-settings__input ai-settings__mcp-field"
            :value="s.command"
            :placeholder="t('agentSettings.mcpCommand')"
            spellcheck="false"
            @change="settingsStore.updateAgentMcpServer(s.id, { command: ($event.target as HTMLInputElement).value.trim() })"
          />
        </label>
        <label class="ai-settings__mcp-field-wrap ai-settings__mcp-field--args">
          <span class="ai-settings__mcp-field-label">{{ t('agentSettings.mcpArgs') }}</span>
          <input
            class="ai-settings__input ai-settings__mcp-field"
            :value="argsTextFor(s.id)"
            :placeholder="t('agentSettings.mcpArgs')"
            spellcheck="false"
            @change="onArgsInput(s.id, ($event.target as HTMLInputElement).value)"
          />
        </label>
        <label class="ai-settings__mcp-field-wrap ai-settings__mcp-field--url">
          <span class="ai-settings__mcp-field-label">{{ t('agentSettings.mcpUrl') }}</span>
          <input
            class="ai-settings__input ai-settings__mcp-field"
            :value="s.url ?? ''"
            :placeholder="t('agentSettings.mcpUrl')"
            spellcheck="false"
            @change="settingsStore.updateAgentMcpServer(s.id, { url: ($event.target as HTMLInputElement).value.trim() || null })"
          />
        </label>
        <label class="ai-settings__mcp-field-wrap ai-settings__mcp-field--headers">
          <span class="ai-settings__mcp-field-label">{{ t('agentSettings.mcpHeaders') }}</span>
          <input
            class="ai-settings__input ai-settings__mcp-field"
            :value="headersTextFor(s.id)"
            :placeholder="t('agentSettings.mcpHeaders')"
            spellcheck="false"
            @change="onHeadersInput(s.id, ($event.target as HTMLInputElement).value)"
          />
        </label>
        <label class="ai-settings__mcp-field-wrap ai-settings__mcp-field--env">
          <span class="ai-settings__mcp-field-label">{{ t('agentSettings.mcpEnv') }}</span>
          <textarea
            class="ai-settings__input ai-settings__mcp-field ai-settings__mcp-env-input"
            :value="envTextFor(s.id)"
            :placeholder="t('agentSettings.mcpEnv')"
            spellcheck="false"
            rows="2"
            @change="onEnvInput(s.id, ($event.target as HTMLTextAreaElement).value)"
          ></textarea>
        </label>
        <input
          type="checkbox"
          :checked="s.enabled"
          :aria-label="t('agentSettings.mcpEnable')"
          @change="settingsStore.updateAgentMcpServer(s.id, { enabled: ($event.target as HTMLInputElement).checked })"
        />
        <button
          type="button"
          class="ai-settings__btn ai-settings__btn--small"
          :disabled="!(s.command.trim() || s.url?.trim()) || mcpTestState[s.id]?.testing"
          @click="testMcpServer(s)"
        >
          {{ mcpTestState[s.id]?.testing ? '…' : t('agentSettings.mcpTest') }}
        </button>
        <button
          type="button"
          class="ai-settings__btn ai-settings__btn--small"
          :aria-label="t('agentSettings.mcpRemove')"
          @click="settingsStore.removeAgentMcpServer(s.id)"
        >
          ×
        </button>
      </li>
      <template v-for="s in settingsStore.agentMcpServers" :key="'t' + s.id">
        <li v-if="mcpTestState[s.id]?.message" class="ai-settings__run">
          <span :class="['ai-settings__mcp-test', mcpTestState[s.id]?.ok ? 'ai-settings__mcp-test--ok' : 'ai-settings__mcp-test--fail']">
            {{ s.id }}:
            {{ mcpTestState[s.id]?.ok ? t('agentSettings.mcpTestOk', { count: mcpTestState[s.id]!.message }) : mcpTestState[s.id]!.message }}
          </span>
        </li>
      </template>
    </ul>
  </div>

  <!-- ④ Agent 提示词模板（可覆盖，S21） -->
  <div class="ai-settings__card">
    <div class="ai-settings__card-info">
      <div class="ai-settings__title-line">
        <h3 class="ai-settings__heading ai-settings__heading--sub">{{ t('agentSettings.promptsHeading') }}</h3>
        <span v-if="promptIsCustomized" class="ai-settings__prompt-badge">{{ t('agentSettings.promptsCustomized') }}</span>
      </div>
      <p class="ai-settings__desc">{{ t('agentSettings.promptsDesc') }}</p>
    </div>

    <div class="ai-settings__row-line">
      <div class="ai-settings__card-info">
        <label class="ai-settings__label font-medium" for="agent-prompt-select">{{ t('agentSettings.promptsSelectLabel') }}</label>
      </div>
      <div class="ai-settings__header-actions">
        <div class="ai-settings__prompt-lang-toggle" role="group" :aria-label="t('agentSettings.promptsSelectLabel')">
          <button
            type="button"
            class="ai-settings__prompt-lang-btn"
            :class="{ 'ai-settings__prompt-lang-btn--active': promptLangSlot === 'zh' }"
            @click="promptLangSlot = 'zh'"
          >
            {{ t('agentSettings.promptsLangZh') }}
          </button>
          <button
            type="button"
            class="ai-settings__prompt-lang-btn"
            :class="{ 'ai-settings__prompt-lang-btn--active': promptLangSlot === 'en' }"
            @click="promptLangSlot = 'en'"
          >
            {{ t('agentSettings.promptsLangEn') }}
          </button>
        </div>
        <select id="agent-prompt-select" v-model="selectedPromptId" class="ai-settings__input ai-settings__prompt-select">
          <optgroup :label="t('agentSettings.promptsGroupAgent')">
            <option :value="AGENT_SYSTEM_TEMPLATE_ID">{{ t('agentSettings.promptsTemplateSystem') }}</option>
          </optgroup>
          <optgroup :label="t('agentSettings.promptsGroupRewrite')">
            <option v-for="a in rewriteActions" :key="a.id" :value="a.id">{{ t(a.labelKey) }}</option>
          </optgroup>
        </select>
      </div>
    </div>

    <details class="ai-settings__prompt-default">
      <summary>{{ t('agentSettings.promptsViewDefault') }}</summary>
      <pre>{{ promptDefaultPreview }}</pre>
    </details>

    <textarea
      class="ai-settings__input ai-settings__prompt-editor"
      rows="7"
      :value="currentPromptOverride"
      :placeholder="t('agentSettings.promptsOverridePlaceholder')"
      spellcheck="false"
      @change="onPromptOverrideInput"
    />

    <div class="ai-settings__header-actions ai-settings__prompt-actions">
      <button type="button" class="ai-settings__btn ai-settings__btn--small" @click="resetPromptTemplate">
        {{ t('agentSettings.promptsReset') }}
      </button>
      <button
        type="button"
        class="ai-settings__btn ai-settings__btn--small"
        :disabled="!Object.keys(settingsStore.agentPromptOverrides || {}).length"
        @click="resetAllPromptTemplates"
      >
        {{ t('agentSettings.promptsResetAll') }}
      </button>
    </div>
  </div>
  </section>
</template>

<style scoped>
.ai-settings {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 10px 0;
}
.ai-settings__card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  background: color-mix(in srgb, var(--bg-hover) 25%, transparent);
  border: 1px solid var(--border);
  border-radius: 8px;
}
.ai-settings__mcp-row {
  display: flex;
  align-items: flex-end;
  gap: 6px;
  flex-wrap: wrap;
}
/* C21 — persistent per-field labels: the sized wrap wraps label + control. */
.ai-settings__mcp-field-wrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ai-settings__mcp-field-label {
  font-size: 10px;
  line-height: 1.2;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ai-settings__mcp-field {
  min-width: 0;
  width: 100%;
}
.ai-settings__mcp-field--name { width: 110px; flex: 0 1 auto; }
.ai-settings__mcp-field--cmd { width: 200px; flex: 1 1 160px; }
.ai-settings__mcp-field--args { width: 160px; flex: 1 1 120px; }
.ai-settings__mcp-field--url { width: 180px; flex: 1 1 140px; }
.ai-settings__mcp-field--headers { width: 170px; flex: 1 1 130px; }
.ai-settings__mcp-field--env {
  width: 170px;
  flex: 1 1 130px;
}
.ai-settings__mcp-env-input {
  resize: vertical;
  font-family: var(--font-mono, monospace);
}
.ai-settings__mcp-test {
  font-size: 11px;
  word-break: break-all;
}
.ai-settings__mcp-test--ok { color: var(--accent, #2ea043); }
.ai-settings__mcp-test--fail { color: var(--danger, #d33); }
.ai-settings__card--row {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 14px;
}
.ai-settings__card--clickable {
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.ai-settings__card--clickable:hover {
  border-color: color-mix(in srgb, var(--accent) 60%, var(--border));
  background: color-mix(in srgb, var(--bg-hover) 38%, transparent);
}
.ai-settings__card-info {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
  min-width: 0;
}
.ai-settings__card-control {
  flex-shrink: 0;
  display: flex;
  align-items: center;
}
.ai-settings__card-header {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ai-settings__heading {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  margin: 0;
}
.ai-settings__heading--sub {
  font-size: 13px;
}
.ai-settings__desc {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.5;
  margin: 0;
}
.ai-settings__tip-card {
  padding: 8px 12px;
  background: var(--bg);
  border: 1px dashed var(--border);
  border-radius: 6px;
  font-size: 11px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
}
.ai-settings__tip-badge {
  color: var(--text-muted);
  line-height: 1.6;
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
}
.ai-settings__kbd {
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg);
  border: 1px solid var(--border);
  box-shadow: 0 1px 0 rgba(0, 0, 0, 0.08);
  color: var(--text);
  margin: 0 1px;
  display: inline-block;
  line-height: 1.2;
}
/* Micro-Toggle Switch Standard (30px x 17px) */
input[type='checkbox'],
.micro-toggle {
  appearance: none;
  -webkit-appearance: none;
  width: 30px !important;
  min-width: 30px !important;
  max-width: 30px !important;
  height: 17px !important;
  border-radius: 17px !important;
  background: color-mix(in srgb, var(--text-faint, #999) 45%, transparent) !important;
  cursor: pointer;
  position: relative;
  outline: none;
  border: none;
  flex-shrink: 0;
  margin: 0;
  padding: 0;
  transition: background-color 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  box-sizing: border-box;
}
input[type='checkbox']::after,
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
  transition: transform var(--dur-jelly, 340ms) var(--ease-jelly, cubic-bezier(0.34, 1.56, 0.64, 1)) !important;
  transform: translateX(0) !important;
}
input[type='checkbox']:checked,
.micro-toggle:checked {
  background: var(--accent, #6366f1) !important;
}
input[type='checkbox']:checked::after,
.micro-toggle:checked::after {
  transform: translateX(13px) !important;
}
input[type='checkbox']:focus-visible,
.micro-toggle:focus-visible {
  box-shadow: 0 0 0 2px var(--bg-elev), 0 0 0 3px var(--accent) !important;
}

.ai-settings__row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: var(--text);
}
.ai-settings__row--toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 10px 14px;
  background: var(--bg-elev);
  border: 1px solid color-mix(in srgb, var(--border) 84%, transparent);
  border-radius: 12px;
  box-shadow: 0 2px 10px -2px rgba(15, 23, 42, 0.04);
  cursor: pointer;
  box-sizing: border-box;
  transition: border-color 0.16s ease, background-color 0.16s ease, box-shadow 0.16s ease;
}
.ai-settings__row--toggle:hover {
  border-color: color-mix(in srgb, var(--accent) 60%, var(--border));
}
.ai-settings__row--toggle > span {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  padding-right: 12px;
}
.ai-settings__row--compact {
  padding: 8px 14px;
}
.ai-settings__title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  line-height: 1.4;
}
.ai-settings__title-line .ai-settings__heading {
  margin: 0;
  line-height: 1.4;
}
.ai-settings__kbd-badge {
  font-size: 10.5px;
  font-family: var(--font-mono, monospace);
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--text) 8%, transparent);
  color: var(--text-muted);
  border: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  line-height: 1.4;
  font-weight: 500;
  user-select: none;
  display: inline-flex;
  align-items: center;
  vertical-align: middle;
}
.ai-settings__label {
  min-width: 110px;
  color: var(--text);
  font-size: 12px;
}
.ai-settings__hint {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}
.ai-settings__group {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-left: 6px;
  border-left: 2px solid var(--border);
  margin-left: 6px;
}
.ai-settings__input {
  flex: 1;
  background: var(--bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 6px 8px;
  font-size: 12px;
}
/* S21 — Agent prompt templates card */
.ai-settings__prompt-badge {
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid var(--accent);
  color: var(--accent);
  font-size: 11px;
  white-space: nowrap;
}
.ai-settings__prompt-lang-toggle {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: hidden;
}
.ai-settings__prompt-lang-btn {
  padding: 4px 10px;
  border: none;
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.ai-settings__prompt-lang-btn--active {
  background: var(--accent);
  color: var(--accent-fg, #ffffff);
}
.ai-settings__prompt-select {
  flex: 0 1 auto;
  min-width: 180px;
}
.ai-settings__prompt-default {
  border: 1px dashed var(--border);
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 12px;
}
.ai-settings__prompt-default summary {
  cursor: pointer;
  color: var(--text-muted, var(--text));
  user-select: none;
}
.ai-settings__prompt-default pre {
  margin: 8px 0 2px;
  padding: 8px;
  max-height: 200px;
  overflow: auto;
  background: var(--bg);
  border-radius: 6px;
  font-size: 11px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
.ai-settings__prompt-editor {
  width: 100%;
  font-family: var(--font-mono, ui-monospace, monospace);
  line-height: 1.5;
  resize: vertical;
}
.ai-settings__prompt-actions {
  justify-content: flex-end;
}
.ai-settings__keybox {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ai-settings__keyrow {
  display: flex;
  flex: 1;
  gap: 6px;
}
.ai-settings__btn {
  padding: 6px 10px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.ai-settings__btn:hover:not(:disabled) {
  border-color: var(--accent);
  background: var(--bg-hover);
}
.ai-settings__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.ai-settings__model-input-group {
  display: flex;
  flex: 1;
  gap: 6px;
}
.ai-settings__btn--fetch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.ai-settings__spin {
  animation: ai-spin 0.9s linear infinite;
}
@keyframes ai-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.ai-settings__hints-list {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-left: 120px;
}
.ai-settings__hints-label {
  color: var(--text-muted);
  font-size: 11px;
}
.ai-settings__hint-chip {
  background: var(--bg-soft, rgba(125, 125, 125, 0.08));
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 2px 7px;
  font-size: 11px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.ai-settings__hint-chip:hover {
  color: var(--accent);
  border-color: var(--accent);
  background: var(--bg-hover);
}
.ai-settings__hint-chip.is-active {
  color: var(--accent);
  border-color: var(--accent);
  font-weight: 500;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.ai-settings__btn--primary {
  background: var(--accent, #6366f1);
  border-color: var(--accent, #6366f1);
  color: var(--accent-fg, #ffffff);
}
.ai-settings__keystatus {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-left: 120px;
  font-size: 11px;
}
.ai-settings__pill {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--bg);
  border: 1px solid var(--border);
}
.ai-settings__pill--ok {
  color: #16a34a;
  border-color: rgba(22, 163, 74, 0.4);
}
.ai-settings__pill--warn {
  color: #d97706;
  border-color: rgba(217, 119, 6, 0.4);
}
.ai-settings__pill--err {
  color: #dc2626;
  border-color: rgba(220, 38, 38, 0.4);
}
.ai-settings__msg--ok { color: #16a34a; }
.ai-settings__msg--err { color: #dc2626; }
.ai-settings__note {
  font-size: 11px;
  color: var(--text-muted);
  margin: 4px 0 0;
}
.ai-settings__heading--sub {
  margin-top: 14px;
}
.ai-settings__list-group {
  display: flex;
  flex-direction: column;
  background: var(--bg-elev);
  border: 1px solid color-mix(in srgb, var(--border) 84%, transparent);
  border-radius: 12px;
  overflow: hidden;
  box-shadow: 0 2px 10px -2px rgba(15, 23, 42, 0.04);
}
.ai-settings__list-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 8px 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
  box-sizing: border-box;
  transition: background-color 0.12s ease;
}
.ai-settings__list-row:last-child {
  border-bottom: none;
}
.ai-settings__list-row--clickable {
  cursor: pointer;
}
.ai-settings__list-row--clickable:hover {
  background: color-mix(in srgb, var(--bg-hover) 35%, transparent);
}
.ai-settings__list-row--block {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
}
.ai-settings__list-row--dual {
  display: flex;
  align-items: stretch;
  padding: 0;
  gap: 0;
}
.ai-settings__dual-col {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 14px;
  min-width: 0;
  box-sizing: border-box;
}
.ai-settings__dual-col--clickable {
  cursor: pointer;
  transition: background-color 0.12s ease;
}
.ai-settings__dual-col--clickable:hover {
  background: color-mix(in srgb, var(--bg-hover) 35%, transparent);
}
.ai-settings__col-divider {
  width: 1px;
  align-self: stretch;
  background: color-mix(in srgb, var(--border) 55%, transparent);
  flex-shrink: 0;
}
@media (max-width: 600px) {
  .ai-settings__list-row--dual {
    flex-direction: column;
  }
  .ai-settings__col-divider {
    width: 100%;
    height: 1px;
  }
}
.ai-settings__row-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 0;
}
.ai-settings__row-control {
  flex-shrink: 0;
  display: flex;
  align-items: center;
}
.ai-settings__recent-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.ai-settings__btn--refresh {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  font-size: 11px;
  color: var(--text-muted);
  border-radius: 4px;
}
.ai-settings__btn--refresh:hover {
  color: var(--accent);
  border-color: var(--accent);
}
.ai-settings__runs-body {
  margin: 0;
}
.ai-settings__hint--muted {
  font-size: 11.5px;
  color: var(--text-muted);
  margin: 0;
}
.ai-settings__row--block {
  align-items: flex-start;
}
.ai-settings__input--narrow {
  flex: 0 0 64px;
  max-width: 64px;
  text-align: center;
}
.ai-settings__runs {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ai-settings__runs-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 240px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
}
.ai-settings__run {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-bottom: 1px solid var(--border);
}
.ai-settings__run:last-child {
  border-bottom: none;
}
.ai-settings__run-link {
  background: transparent;
  border: none;
  padding: 0;
  margin: 0;
  cursor: pointer;
  flex-shrink: 0;
}
.ai-settings__run-link:hover code {
  text-decoration: underline;
}
.ai-settings__run-id {
  font-family: "JetBrains Mono", Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--accent, #6366f1);
}
.ai-settings__run-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
}
.ai-settings__run-pill {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  background: var(--bg-soft);
  color: var(--text-muted);
}
.ai-settings__run-pill--ok {
  color: #16a34a;
  background: rgba(22, 163, 74, 0.12);
}
.ai-settings__run-pill--running {
  color: #d97706;
  background: rgba(217, 119, 6, 0.12);
}
.ai-settings__run-pill--error,
.ai-settings__run-pill--cancelled,
.ai-settings__run-pill--rejected {
  color: #dc2626;
  background: rgba(220, 38, 38, 0.12);
}
.ai-settings__run-kind {
  font-style: italic;
}
.ai-settings__run-usage {
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
  font-size: 11px;
}
.ai-settings__btn--small {
  padding: 4px 10px;
  font-size: 11px;
  align-self: flex-start;
}

/* v4.0 P5 — Ollama detect / pull / model-picker block */
.ai-settings__ollama {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ai-settings__ollama-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.ai-settings__pull {
  flex-direction: column;
  align-items: stretch;
}
.ai-settings__pullbar {
  width: 100%;
  height: 6px;
  border-radius: 3px;
  background: var(--bg);
  border: 1px solid var(--border);
  overflow: hidden;
}
.ai-settings__pullbar-fill {
  height: 100%;
  background: var(--accent, #6366f1);
  transition: width 120ms ease-out;
}
@keyframes ai-settings-pullbar-indeterminate {
  0%   { transform: translateX(-100%); }
  100% { transform: translateX(2000%); }
}
.ai-settings__pullbar-fill--indeterminate {
  width: 6%;
  animation: ai-settings-pullbar-indeterminate 1.4s ease-in-out infinite;
}
.ai-settings__ollama-models {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ai-settings__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ai-settings__chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 11px;
  cursor: pointer;
  background: var(--bg);
  color: var(--text);
}
.ai-settings__chip:hover {
  border-color: var(--accent);
}
.ai-settings__chip input {
  /* Radio is the source of truth for a11y; visually we use the chip
     border + background to indicate selection. */
  position: absolute;
  opacity: 0;
  pointer-events: none;
}
.ai-settings__chip--selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent, #6366f1) 12%, var(--bg));
}
.ai-settings__chip--missing {
  /* Preset model not yet pulled — still selectable so the user can pick
     it before pulling, but visually faded. */
  opacity: 0.55;
}

/* Multi-provider profile cards & model management */
.ai-settings__card-header-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.ai-settings__row-line {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
}
.ai-settings__header-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}
.ai-settings__v-divider {
  width: 1px;
  height: 16px;
  background: color-mix(in srgb, var(--border) 80%, transparent);
}
.ai-settings__switch-combo {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
}
.ai-settings__switch-text {
  font-size: 12px;
  font-weight: 500;
  color: var(--text);
  white-space: nowrap;
}
.ai-settings__profiles-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 4px;
}
.ai-settings__profiles-list.is-disabled {
  opacity: 0.6;
  filter: grayscale(0.25);
  transition: opacity 0.2s ease, filter 0.2s ease;
}
.ai-settings__profile-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px 15px;
  background: var(--bg-elev);
  border: 1px solid color-mix(in srgb, var(--border) 84%, transparent);
  border-radius: 12px;
  box-shadow: 0 2px 10px -2px rgba(15, 23, 42, 0.04);
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.ai-settings__profile-card:hover {
  border-color: color-mix(in srgb, var(--accent) 36%, var(--border));
}
.ai-settings__profile-card.is-active {
  border-color: color-mix(in srgb, var(--accent) 42%, var(--border));
  box-shadow: 0 4px 14px -4px color-mix(in srgb, var(--accent) 14%, transparent);
}
.ai-settings__profile-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ai-settings__profile-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ai-settings__profile-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.ai-settings__profile-tag {
  font-size: 10px;
  font-family: monospace;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-hover);
  color: var(--text-muted);
}
.ai-settings__profile-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ai-settings__profile-diag {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background: var(--bg-hover);
  border-radius: 6px;
  font-size: 11px;
}
.ai-settings__diag-msg {
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-settings__profile-quick-info {
  display: flex;
  align-items: center;
  gap: 16px;
  font-size: 11px;
  color: var(--text-muted);
  flex-wrap: wrap;
  padding: 1px 0;
}
.ai-settings__info-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}
.ai-settings__info-label {
  color: var(--text-muted);
  font-size: 11px;
  white-space: nowrap;
  flex-shrink: 0;
}
.ai-settings__info-code {
  font-family: monospace;
  background: var(--bg-hover);
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 10.5px;
  color: var(--text);
  max-width: 380px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: inline-block;
  vertical-align: middle;
}
.ai-settings__profile-drawer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 13px;
  background: color-mix(in srgb, var(--bg-hover) 40%, transparent);
  border: 1px solid var(--border);
  border-radius: 10px;
  margin-top: 4px;
}
.ai-settings__models-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 4px;
  padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
}
.ai-settings__models-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 11px;
}
.ai-settings__models-title {
  font-weight: 600;
  color: var(--text);
}
.ai-settings__models-count {
  color: var(--text-muted);
  font-weight: normal;
}
.ai-settings__models-hint {
  font-size: 10px;
  color: var(--text-muted);
}
.ai-settings__models-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ai-settings__model-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 7px;
  font-size: 11px;
  cursor: pointer;
  transition: all 0.15s ease;
  user-select: none;
}
.ai-settings__model-chip:hover {
  border-color: var(--accent);
  background: var(--bg-hover);
}
.ai-settings__model-chip.is-selected {
  border-color: color-mix(in srgb, var(--accent, #6366f1) 48%, transparent);
  background: color-mix(in srgb, var(--accent, #6366f1) 13%, transparent);
  font-weight: 500;
}
.ai-settings__model-default-dot {
  color: var(--accent, #6366f1);
  font-weight: bold;
  font-size: 11px;
}
.ai-settings__model-name {
  color: var(--text);
}
.ai-settings__model-del {
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 0 2px;
  font-size: 12px;
  line-height: 1;
  border-radius: 3px;
}
.ai-settings__model-del:hover {
  color: #dc2626;
  background: rgba(220, 38, 38, 0.1);
}
.ai-settings__model-add-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ai-settings__model-input-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  max-width: 340px;
}
.ai-settings__input--sm {
  height: 28px;
  padding: 0 8px;
  font-size: 11.5px;
  border-radius: 6px;
  box-sizing: border-box;
}
.ai-settings__preset-quick-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11px;
  margin-top: 2px;
}
.ai-settings__preset-label {
  color: var(--text-muted);
  font-size: 10.5px;
  white-space: nowrap;
}
.ai-settings__hint-chip {
  padding: 2px 7px;
  border-radius: 4px;
  border: 1px dashed var(--border);
  background: color-mix(in srgb, var(--bg-hover) 40%, transparent);
  color: var(--text-muted);
  font-size: 10.5px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.ai-settings__hint-chip:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--bg));
}
.ai-settings__fetched-drawer {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  background: var(--bg-hover);
  border-radius: 6px;
  font-size: 11px;
}
.ai-settings__fetched-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.ai-settings__fetched-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ai-settings__hint-chip.is-added {
  opacity: 0.6;
  cursor: default;
}
.ai-settings__badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
}
.ai-settings__badge--active {
  background: color-mix(in srgb, var(--accent, #6366f1) 15%, transparent);
  color: var(--accent, #6366f1);
  border: 1px solid var(--accent, #6366f1);
}
.ai-settings__btn--xs {
  height: 22px;
  padding: 0 8px;
  font-size: 10.5px;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  line-height: 1;
  box-sizing: border-box;
}
.ai-settings__btn--sm {
  height: 28px;
  padding: 0 10px;
  font-size: 11.5px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  line-height: 1;
  box-sizing: border-box;
}
.ai-settings__btn--diag {
  color: var(--text);
}
.ai-settings__btn--diag:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}
.ai-settings__btn--edit.is-active {
  border-color: var(--accent, #6366f1);
  color: var(--accent, #6366f1);
  background: color-mix(in srgb, var(--accent, #6366f1) 12%, transparent);
}
.ai-settings__btn--danger:hover {
  border-color: #dc2626;
  color: #dc2626;
  background: rgba(220, 38, 38, 0.08);
}

/* Modal Dialog */
.ai-settings__modal-backdrop {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(2px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}
.ai-settings__modal {
  width: 460px;
  max-width: 90vw;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.25);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ai-settings__modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
}
.ai-settings__modal-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}
.ai-settings__modal-close {
  border: none;
  background: transparent;
  font-size: 18px;
  color: var(--text-muted);
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
}
.ai-settings__modal-close:hover {
  color: var(--text);
  background: var(--bg-hover);
}
.ai-settings__modal-body {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 70vh;
  overflow-y: auto;
}
.ai-settings__modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-hover) 30%, transparent);
}
.ai-settings__modal-models-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
}
.ai-settings__modal-models-input-row {
  display: flex;
  gap: 6px;
}

/* Mobile Responsive Adjustments (<=640px) */
@media (max-width: 640px) {
  .ai-settings__card-header-row {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }
  .ai-settings__card-header-row .ai-settings__card-info {
    width: 100%;
    flex: none;
  }
  .ai-settings__card-header-row .ai-settings__header-actions {
    width: 100%;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  .ai-settings__card-header-row .ai-settings__switch-combo {
    margin-left: auto;
  }

  .ai-settings__row-line {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }
  .ai-settings__row-line .ai-settings__card-info {
    width: 100%;
    flex: none;
  }
  .ai-settings__row-line .ai-settings__header-actions {
    width: 100%;
    justify-content: space-between;
    align-items: center;
  }

  .ai-settings__model-add-bar {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .ai-settings__model-input-wrap {
    width: 100%;
    max-width: 100%;
    flex: 1 1 100%;
  }
  .ai-settings__btn--fetch {
    width: 100%;
    justify-content: center;
  }

  .ai-settings__info-code {
    max-width: 200px;
  }

  .ai-settings__profile-header {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .ai-settings__profile-meta {
    width: 100%;
    justify-content: space-between;
  }
  .ai-settings__profile-actions {
    width: 100%;
    justify-content: flex-end;
    flex-wrap: wrap;
  }

  .ai-settings__modal {
    width: 94vw;
    max-height: 85vh;
  }
}
</style>
