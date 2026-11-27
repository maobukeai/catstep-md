<script setup lang="ts">
/**
 * GithubSyncSettings — v2.6 Settings → GitHub sync panel.
 *
 * Three states:
 *   1. No PAT          → "Connect with GitHub" + token input + help link
 *   2. PAT, not linked → repo picker + "Create new vault repo" button
 *   3. Linked          → status, auto-push toggle, auto-pull interval,
 *                        manual push/pull buttons, unlink, switch repo
 *
 * Lives inside SettingsPanel.vue under the AutoGit section so the
 * "version history → GitHub backup" story reads top-down.
 */
import { ref, computed, onMounted, watch } from 'vue';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useGithubSyncStore, classifyPushError, classifyPullError, type CryptoStatus } from '../stores/githubSync';
import { useSettingsStore } from '../stores/settings';
import { useWorkspaceStore } from '../stores/workspace';
import { useToastsStore } from '../stores/toasts';
import { useI18n } from '../i18n';
import { hasGitBackend, isTauri } from '../lib/platform';

const sync = useGithubSyncStore();
const settings = useSettingsStore();
const workspace = useWorkspaceStore();
const toasts = useToastsStore();
const { t } = useI18n();

const PAT_HELP_URL =
  'https://github.com/settings/tokens/new?scopes=repo&description=CatstepMD%20sync';

const tokenInput = ref('');
const tokenSaving = ref(false);
const newRepoName = ref('catstep-notes');
const newRepoPrivate = ref(true);
const creatingRepo = ref(false);
const linking = ref(false);
const showAdvanced = ref(false);

// v2.6.3 — multi-provider + E2EE state
// PR #150 narrowed this to 'github' | 'gitea'; restored to the full set —
// GitLab and custom HTTPS remotes have been supported since v2.6.3 and are
// still reachable through the clone-URL path below.
const providerChoice = ref<'github' | 'gitlab' | 'gitea' | 'custom'>('github');
const giteaCloneUrl = ref('');
const enableE2ee = ref(false);
const passphraseInput = ref('');
const passphraseSaving = ref(false);
const decrypting = ref(false);
// Gitea sub-state for the multi-step setup flow within the not-linked card.
const giteaStep = ref<'url' | 'token' | 'ready'>('url');
const giteaUrlInput = ref('');
const giteaUrlValidating = ref(false);
const giteaTokenInput = ref('');
const giteaTokenSaving = ref(false);
const giteaRepoName = ref('catstep-notes');
const giteaRepoPrivate = ref(true);
const giteaCreatingRepo = ref(false);
const giteaLinking = ref(false);
const commitMsg = ref('');
// C05 — per-device E2EE key state from `crypto_status` (marker-file check,
// no keychain access). `status.encrypted` says the LINK is encrypted, but a
// freshly linked device has no passphrase yet — without this line the panel
// can't show that pulled ciphertext was never decrypted here.
const localCrypto = ref<CryptoStatus | null>(null);

async function refreshLocalCrypto() {
  if (!isTauri() || !hasGitBackend() || !workspace.currentFolder) {
    localCrypto.value = null;
    return;
  }
  try {
    localCrypto.value = await sync.cryptoStatus(workspace.currentFolder);
  } catch {
    // A local marker-file probe failing is not actionable; leave the last
    // known state (or null) and let push/pull errors speak for themselves.
  }
}
// v3.0 note: proxy URL UI lives in its own ProxySettings.vue card, sibling
// to this one in the Sync category. We don't store proxy state here anymore.

// v3.0 — upgrade-to-E2EE flow for an already-linked plaintext workspace.
// Shown only when sync.status.linked && !sync.status.encrypted.
const upgradePassphrase = ref('');
const upgradeConfirm = ref('');
const upgradeAcknowledged = ref(false);
const upgrading = ref(false);
const upgradeOpen = ref(false);

/** Return the provider-specific i18n key for a toast/status message. */
function tSync(key: string, params?: Record<string, string | number>): string {
  const gitea: Record<string, string> = {
    pushedToast: 'giteaPushedToast',
    pulledToast: 'giteaPulledToast',
    repoCreatedToast: 'giteaRepoCreatedToast',
  };
  const actual = providerChoice.value === 'gitea' ? (gitea[key] ?? key) : key;
  return t(`githubSync.${actual}`, params);
}

async function startE2eeUpgrade() {
  upgradeOpen.value = true;
}
function cancelE2eeUpgrade() {
  upgradeOpen.value = false;
  upgradePassphrase.value = '';
  upgradeConfirm.value = '';
  upgradeAcknowledged.value = false;
}
async function commitE2eeUpgrade() {
  if (!workspace.currentFolder) return;
  if (upgradePassphrase.value.length < 8) {
    toasts.warning(t('githubSync.upgradeShortPassphrase'));
    return;
  }
  if (upgradePassphrase.value !== upgradeConfirm.value) {
    toasts.warning(t('githubSync.upgradeMismatch'));
    return;
  }
  if (!upgradeAcknowledged.value) {
    toasts.warning(t('githubSync.upgradeNotAcknowledged'));
    return;
  }
  upgrading.value = true;
  try {
    await sync.enableEncryption(workspace.currentFolder, upgradePassphrase.value);
    toasts.success(t('githubSync.upgradeDoneToast'));
    void refreshLocalCrypto();
    cancelE2eeUpgrade();
  } catch (e) {
    toasts.error(`${t('githubSync.upgradeFailed')}: ${e}`);
  } finally {
    upgrading.value = false;
  }
}

onMounted(async () => {
  if (!isTauri() || !hasGitBackend()) {
    return;
  }
  await sync.refreshHasToken();
  if (workspace.currentFolder) {
    await sync.refreshStatus(workspace.currentFolder);
    // Sync provider choice with the linked workspace's provider so the
    // correct setup flow (GitHub / Gitea) is shown.
    if (sync.status?.provider) {
      providerChoice.value = sync.status.provider as any;
    }
  }
  // Initialize Gitea state when the active (or linked) provider is Gitea.
  if (sync.status?.provider === 'gitea' || providerChoice.value === 'gitea') {
    await initGiteaState();
  }
  // C05 — show this device's E2EE key state alongside the (link-level)
  // encrypted flag.
  void refreshLocalCrypto();
  // GitHub-specific preloading only when GitHub is the active provider.
  if (providerChoice.value === 'github' && sync.hasToken && !sync.isLinked) {
    await Promise.all([sync.refreshUser(), sync.listRepos().catch(() => {})]);
  } else if (providerChoice.value === 'github' && sync.hasToken && sync.isLinked) {
    void sync.refreshUser();
  }
});

/** Reconnect after the saved token went bad: drop the dead credential so the
 *  sign-in form reappears (the workspace ↔ repo link is kept). */
async function reconnect() {
  await sync.clearToken();
}

watch(
  () => workspace.currentFolder,
  (f) => {
    void sync.refreshStatus(f);
    void refreshLocalCrypto();
  },
);

// The key marker only appears after the user sets a passphrase (or after
// link-with-encryption on a fresh device), so re-probe when the encrypted
// flag flips.
watch(
  () => sync.status?.encrypted,
  () => {
    void refreshLocalCrypto();
  },
);

watch(
  () => providerChoice.value,
  (p) => {
    if (p === 'gitea') {
      void initGiteaState();
    }
  },
);

async function saveToken() {
  const tok = tokenInput.value.trim();
  if (!tok) return;
  tokenSaving.value = true;
  try {
    await sync.setToken(tok, providerChoice.value);
    tokenInput.value = '';
    toasts.success(t('githubSync.tokenSavedToast'));
    // #229 — only GitHub tokens can be validated against api.github.com.
    // A GitLab / Gitea / ForgeJo token fails that call by definition, and the
    // catch below used to DELETE it — which made self-hosted sync impossible
    // to set up even though push/pull work fine (libgit2 + the token, no
    // provider API involved). Skip the probe for non-GitHub providers; a bad
    // token there surfaces on the first push instead.
    if (providerChoice.value !== 'github') return;
    // Pre-load repos for the picker.
    await sync.listRepos().catch((e) => {
      toasts.error(`${t('githubSync.tokenInvalid')}: ${e}`);
      // The token is bad. Clear it so the user gets a clean retry.
      void sync.clearToken();
    });
  } catch (e) {
    toasts.error(String(e));
  } finally {
    tokenSaving.value = false;
  }
}

async function clearToken() {
  if (sync.status?.linked && workspace.currentFolder) {
    await sync.unlink(workspace.currentFolder).catch(() => {});
  }
  await sync.clearToken();
  toasts.info(t('githubSync.tokenClearedToast'));
}

async function refreshRepos() {
  try {
    await sync.listRepos();
  } catch (e) {
    toasts.error(String(e));
  }
}

async function createRepo() {
  const name = newRepoName.value.trim();
  if (!name) return;
  creatingRepo.value = true;
  try {
    const repo = await sync.createRepo(name, newRepoPrivate.value);
    toasts.success(tSync('repoCreatedToast', { name: repo.full_name }));
    newRepoName.value = '';
    // Auto-link if a workspace is open.
    if (workspace.currentFolder) {
      await link(repo.clone_url);
    }
  } catch (e) {
    toasts.error(`${t('githubSync.repoCreateFailed')}: ${e}`);
  } finally {
    creatingRepo.value = false;
  }
}

async function link(remoteUrl: string) {
  if (!workspace.currentFolder) {
    toasts.warning(t('githubSync.noWorkspace'));
    return;
  }
  if (!settings.autoGitEnabled) {
    // GitHub sync only pushes commits — turning AutoGit on is a hard
    // prerequisite. Flip it on for the user instead of refusing.
    settings.toggleAutoGit();
  }
  linking.value = true;
  try {
    await sync.link(workspace.currentFolder, remoteUrl, {
      encrypted: enableE2ee.value,
      provider: providerChoice.value,
    });
    toasts.success(t('githubSync.linkedToast'));
  } catch (e) {
    toasts.error(`${t('githubSync.linkFailed')}: ${e}`);
  } finally {
    linking.value = false;
  }
}

async function linkGiteaClone() {
  const url = giteaCloneUrl.value.trim();
  if (!url) return;
  await link(url);
  giteaCloneUrl.value = '';
}

async function savePassphrase() {
  if (!workspace.currentFolder) return;
  const pw = passphraseInput.value;
  if (!pw) return;
  passphraseSaving.value = true;
  try {
    await sync.setPassphrase(workspace.currentFolder, passphraseInput.value);
    passphraseInput.value = '';
    toasts.success(t('githubSync.passphraseSavedToast'));
    void refreshLocalCrypto();
  } catch (e) {
    toasts.error(`${t('githubSync.passphraseFailed')}: ${e}`);
  } finally {
    passphraseSaving.value = false;
  }
}

async function decryptNow() {
  if (!workspace.currentFolder) return;
  decrypting.value = true;
  try {
    await sync.decryptNow(workspace.currentFolder);
    toasts.success(t('githubSync.decryptedToast'));
    void refreshLocalCrypto();
    window.dispatchEvent(new CustomEvent('solomd:remote-pulled'));
  } catch (e) {
    toasts.error(`${t('githubSync.decryptFailed')}: ${e}`);
  } finally {
    decrypting.value = false;
  }
}

async function unlink() {
  if (!workspace.currentFolder) return;
  // C06 — one click drops the whole sync chain (link + auto-push/pull +
  // last-synced timestamps). Re-linking is easy, but a mis-click also
  // silently stops backups, so confirm first (same pattern as the other
  // destructive one-clicks: window.confirm).
  if (!window.confirm(t('githubSync.unlinkConfirm'))) return;
  try {
    await sync.unlink(workspace.currentFolder);
    toasts.info(t('githubSync.unlinkedToast'));
  } catch (e) {
    toasts.error(String(e));
  }
}

async function pushNow() {
  if (!workspace.currentFolder) return;
  if (!commitMsg.value.trim()) {
    toasts.warning(t('githubSync.commitMsgEmptyError'));
    return;
  }
  try {
    await sync.push(workspace.currentFolder, commitMsg.value.trim());
    commitMsg.value = '';
    toasts.success(tSync('pushedToast'));
  } catch (e) {
    const errType = classifyPushError(e);
    if (errType === 'protected-branch') {
      toasts.warning(t('githubSync.pushBlockedByBranchProtection'), 8000);
    } else if (errType === 'non-fast-forward') {
      toasts.warning(t('githubSync.pushRejectedPullFirst'), 8000);
    } else {
      toasts.error(`${t('githubSync.pushFailed')}: ${e}`);
    }
  }
}

async function pullNow() {
  if (!workspace.currentFolder) return;
  // Same guard as the command-palette / status-pill pull: with unresolved
  // conflicts the backend skips its pre-pull safety commit, so the merge
  // would just fail. The conflict panel is the way out.
  if (sync.hasConflicts) {
    toasts.warning(t('githubSync.pullBlockedByConflicts'));
    return;
  }
  try {
    const r = await sync.pull(workspace.currentFolder);
    if (r.kind === 'up_to_date') {
      if (r.pending_decryption) {
        // E2EE fresh-device bootstrap: "up to date" would hide that the
        // notes were never decrypted on this device.
        toasts.warning(t('githubSync.pullPendingDecryption'), 8000);
      } else {
        toasts.info(t('githubSync.upToDate'));
      }
    } else if (r.kind === 'conflicts') {
      toasts.warning(t('githubSync.pullConflicts', { n: String(r.conflicts.length) }));
    } else {
      toasts.success(tSync('pulledToast'));
      if (r.pending_decryption) {
        toasts.warning(t('githubSync.pullPendingDecryption'), 8000);
      }
      window.dispatchEvent(new CustomEvent('solomd:remote-pulled'));
    }
  } catch (e) {
    const errType = classifyPullError(e);
    if (errType === 'auth') {
      // Handled by store.tokenInvalid flag → reconnect banner
    } else {
      toasts.error(`${t('githubSync.pullFailed')}: ${e}`);
    }
  }
}

async function setAutoPush(checked: boolean) {
  if (!workspace.currentFolder || !sync.status?.linked) return;
  try {
    await sync.setConfig(
      workspace.currentFolder,
      checked,
      sync.status.auto_pull_minutes,
    );
    toasts.info(checked ? t('githubSync.autoPushOn') : t('githubSync.autoPushOff'));
  } catch (e) {
    toasts.error(String(e));
  }
}

async function setAutoPullMinutes(v: number) {
  if (!workspace.currentFolder || !sync.status?.linked) return;
  try {
    await sync.setConfig(
      workspace.currentFolder,
      sync.status.auto_push,
      Number.isFinite(v) && v >= 0 ? v : 0,
    );
  } catch (e) {
    toasts.error(String(e));
  }
}

function openPATHelp() {
  void openUrl(PAT_HELP_URL);
}

// ─── Gitea helpers ──────────────────────────────────────────

let _initGiteaBusy = false;
async function initGiteaState() {
  if (_initGiteaBusy) return;
  _initGiteaBusy = true;
  try {
    const saved = await sync.getGiteaUrl();
    if (saved) {
      giteaUrlInput.value = saved;
      await sync.refreshHasGiteaToken();
      if (sync.hasGiteaToken) {
        giteaStep.value = 'ready';
        await sync.listGiteaRepos(saved).catch(() => {});
      } else {
        giteaStep.value = 'token';
      }
    } else {
      giteaStep.value = 'url';
    }
  } finally {
    _initGiteaBusy = false;
  }
}

async function saveGiteaUrl() {
  const url = giteaUrlInput.value.trim();
  if (!url) return;
  giteaUrlValidating.value = true;
  try {
    const valid = await sync.validateGiteaUrl(url);
    if (valid) {
      await sync.setGiteaUrl(url);
      giteaStep.value = 'token';
    } else {
      toasts.warning(t('githubSync.giteaUnreachable'));
    }
  } catch (e) {
    toasts.error(String(e));
  } finally {
    giteaUrlValidating.value = false;
  }
}

async function saveGiteaToken() {
  const tok = giteaTokenInput.value.trim();
  if (!tok) return;
  giteaTokenSaving.value = true;
  try {
    await sync.setGiteaToken(tok);
    giteaTokenInput.value = '';
    giteaStep.value = 'ready';
    toasts.success(t('githubSync.giteaTokenSavedToast'));
    await sync.listGiteaRepos(sync.giteaUrl).catch(() => {});
  } catch (e) {
    toasts.error(`${t('githubSync.giteaTokenInvalid')}: ${e}`);
    void sync.clearGiteaToken();
  } finally {
    giteaTokenSaving.value = false;
  }
}

async function clearGiteaToken() {
  if (sync.status?.linked && workspace.currentFolder) {
    await sync.unlink(workspace.currentFolder).catch(() => {});
  }
  await sync.clearGiteaToken();
  giteaStep.value = 'token';
  toasts.info(t('githubSync.giteaTokenClearedToast'));
}

async function refreshGiteaRepos() {
  try {
    await sync.listGiteaRepos(sync.giteaUrl);
  } catch (e) {
    toasts.error(String(e));
  }
}

async function linkGiteaRepo(cloneUrl: string) {
  if (!workspace.currentFolder) { toasts.warning(t('githubSync.noWorkspace')); return; }
  if (!settings.autoGitEnabled) settings.toggleAutoGit();
  giteaLinking.value = true;
  try {
    await sync.link(workspace.currentFolder, cloneUrl, {
      encrypted: enableE2ee.value,
      provider: 'gitea',
    });
    toasts.success(t('githubSync.linkedToast'));
  } catch (e) {
    toasts.error(String(e));
  } finally {
    giteaLinking.value = false;
  }
}

async function createGiteaRepoAction() {
  const name = giteaRepoName.value.trim();
  if (!name) return;
  giteaCreatingRepo.value = true;
  try {
    const repo = await sync.createGiteaRepo(sync.giteaUrl, name, giteaRepoPrivate.value);
    toasts.success(tSync('repoCreatedToast', { name: repo.full_name }));
    giteaRepoName.value = '';
    if (workspace.currentFolder) {
      await linkGiteaRepo(repo.clone_url);
    }
  } catch (e) {
    toasts.error(String(e));
  } finally {
    giteaCreatingRepo.value = false;
  }
}

function fmtAgo(ts: number | null): string {
  if (!ts) return t('githubSync.never');
  const dt = Date.now() / 1000 - ts;
  if (dt < 60) return t('githubSync.agoSec', { n: String(Math.floor(dt)) });
  if (dt < 3600) return t('githubSync.agoMin', { n: String(Math.floor(dt / 60)) });
  if (dt < 86400) return t('githubSync.agoHour', { n: String(Math.floor(dt / 3600)) });
  return t('githubSync.agoDay', { n: String(Math.floor(dt / 86400)) });
}

const linkedRepoLabel = computed(() => {
  const url = sync.status?.remote_url ?? '';
  // Match GitHub URLs like github.com/owner/repo or github.com:owner/repo
  const gh = url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/i);
  if (gh) return `${gh[1]}/${gh[2]}`;
  // For any other host (Gitea), extract owner/repo
  const any = url.match(/[:\/]([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (any) return `${any[1]}/${any[2]}`;
  return url;
});
</script>

<template>
  <div class="settings-group ghs-group">
    <div class="settings-group__title">{{ providerChoice === 'gitea' ? 'Gitea 同步' : t('githubSync.heading') }}</div>

    <div class="settings-group__card" style="margin-bottom: 8px;">
      <div class="setting-row">
        <div class="setting-row__info">
          <span class="setting-row__title">{{ t('githubSync.providerTitle') }}</span>
          <p class="setting-row__hint">{{ providerChoice === 'gitea' ? t('githubSync.giteaIntro') : t('githubSync.intro') }}</p>
        </div>
        <div class="setting-row__control">
          <select v-model="providerChoice" class="ghs-select">
            <option value="github">GitHub</option>
            <option value="gitlab">GitLab</option>
            <option value="gitea">Gitea / Forgejo (self-hosted)</option>
            <option value="custom">{{ t('githubSync.customProvider') }}</option>
          </select>
        </div>
      </div>
      <div v-if="providerChoice === 'gitlab' || providerChoice === 'custom'" class="ghs-subhint-row">
        <p class="ghs-help">{{ t('githubSync.nonGithubHint') }}</p>
      </div>
    </div>

    <!-- v3.0 — first-time-setup hint -->
    <div class="ghs-keychain-hint">
      <span class="ghs-badge-tag">提示</span>
      <div>
        <strong>{{ t('githubSync.keychainHintTitle') }}</strong>
        <p>{{ t('githubSync.keychainHintBody') }}</p>
      </div>
    </div>

    <!-- Token-expired banner -->
    <div v-if="sync.tokenInvalid || sync.giteaTokenInvalid" class="ghs-authwarn">
      <span class="ghs-badge-tag ghs-badge-tag--warn">过期</span>
      <div class="ghs-authwarn__body">
        <strong>{{ providerChoice === 'gitea' ? t('githubSync.giteaTokenExpiredTitle') : t('githubSync.tokenExpiredTitle') }}</strong>
        <p>{{ providerChoice === 'gitea' ? t('githubSync.giteaTokenExpiredBanner') : t('githubSync.tokenExpiredBanner') }}</p>
      </div>
      <button class="ghs-btn ghs-btn--primary" @click="reconnect">
        {{ t('githubSync.reconnectBtn') }}
      </button>
    </div>

    <!-- Branch protection push-blocked banner -->
    <div v-if="sync.pushErrorType === 'protected-branch' && sync.isLinked" class="ghs-authwarn" style="border-color: #b45309;">
      <span class="ghs-badge-tag ghs-badge-tag--warn">保护</span>
      <div class="ghs-authwarn__body">
        <strong>{{ t('githubSync.pushBlockedByBranchProtection') }}</strong>
        <p>Go to your Gitea/GitHub server and create a Pull Request with your changes, or remove branch protection on the repository settings.</p>
      </div>
    </div>

    <!-- ──────────────────────────────────────────────────────────────── -->
    <!-- State 1: no PAT — sign-in form                                   -->
    <!-- ──────────────────────────────────────────────────────────────── -->
    <!-- Gitea has its own URL-then-token flow below; every other provider
         (GitHub, GitLab, custom HTTPS) signs in with a bare token here. PR
         #150 had narrowed this to `providerChoice === 'github'`, which left
         GitLab / custom users with no card at all. The provider picker itself
         now lives once, at the top of the panel. -->
    <div v-if="providerChoice !== 'gitea' && !sync.hasToken" class="ghs-card">
      <div class="ghs-card__title">{{ t('githubSync.signInTitle') }}</div>
      <p class="ghs-help">{{ t('githubSync.signInHint') }}</p>
      <p v-if="providerChoice !== 'github'" class="ghs-help">
        {{ t('githubSync.selfHostedTokenHint') }}
      </p>
      <div class="ghs-row">
        <input
          v-model="tokenInput"
          type="password"
          autocomplete="off"
          spellcheck="false"
          class="ghs-input ghs-input--mono"
          :placeholder="t('githubSync.tokenPlaceholder')"
        />
      </div>
      <div class="ghs-row">
        <button class="ghs-btn ghs-btn--primary" :disabled="tokenSaving || !tokenInput.trim()" @click="saveToken">
          {{ tokenSaving ? t('githubSync.tokenSaving') : t('githubSync.tokenSaveBtn') }}
        </button>
        <!-- The PAT help link goes to github.com/settings/tokens — only
             meaningful for GitHub. #229 -->
        <button v-if="providerChoice === 'github'" class="ghs-btn" @click="openPATHelp">
          {{ t('githubSync.tokenGetBtn') }}
        </button>
      </div>
      <p class="ghs-fineprint">{{ t('githubSync.tokenScopeHint') }}</p>
    </div>

    <!-- ─── Gitea: no URL / no token yet ──────────────────────────── -->
    <div v-else-if="providerChoice === 'gitea' && (!sync.hasGiteaToken || giteaStep !== 'ready')" class="ghs-card">
      <!-- Step 1: Gitea server URL -->
      <div v-if="giteaStep === 'url'">
        <div class="ghs-card__title">{{ t('githubSync.giteaUrlTitle') }}</div>
        <p class="ghs-help">{{ t('githubSync.giteaUrlHint') }}</p>
        <div class="ghs-row">
          <input
            v-model="giteaUrlInput"
            type="text"
            class="ghs-input ghs-input--mono"
            placeholder="https://gitea.com or http://gitea.example.com:3000"
          />
          <button
            class="ghs-btn ghs-btn--primary"
            :disabled="giteaUrlValidating || !giteaUrlInput.trim()"
            @click="saveGiteaUrl"
          >
            {{ giteaUrlValidating ? t('githubSync.giteaUrlValidating') : t('githubSync.giteaUrlValidateBtn') }}
          </button>
        </div>
      </div>

      <!-- Step 2: Gitea PAT -->
      <div v-else-if="giteaStep === 'token'">
        <div class="ghs-card__title">{{ t('githubSync.giteaTokenTitle') }}</div>
        <p class="ghs-help">{{ t('githubSync.giteaTokenHint') }}</p>
        <div class="ghs-row">
          <input
            v-model="giteaTokenInput"
            type="password"
            autocomplete="off"
            spellcheck="false"
            class="ghs-input ghs-input--mono"
            :placeholder="t('githubSync.tokenPlaceholder')"
          />
        </div>
        <div class="ghs-row">
          <button
            class="ghs-btn ghs-btn--primary"
            :disabled="giteaTokenSaving || !giteaTokenInput.trim()"
            @click="saveGiteaToken"
          >
            {{ giteaTokenSaving ? t('githubSync.tokenSaving') : t('githubSync.tokenSaveBtn') }}
          </button>
          <button class="ghs-btn" @click="giteaStep = 'url'">
            {{ t('githubSync.backBtn') }}
          </button>
        </div>
      </div>
    </div>

    <!-- ──────────────────────────────────────────────────────────────── -->
    <!-- State 2: PAT / token ready, no link — repo picker / create       -->
    <!-- ──────────────────────────────────────────────────────────────── -->
    <div v-else-if="!sync.isLinked" class="ghs-card">
      <div class="ghs-card__title">
        <!-- Gitea reports its own user via PR #150's REST client. `sync.user`
             comes from api.github.com, so for GitLab / custom remotes it stays
             null and "signed in as …" would be a lie (#229) — those fall back
             to a neutral title. -->
        <template v-if="providerChoice === 'gitea'">
          {{ t('githubSync.giteaSignedInAs', { user: sync.giteaUser?.login ?? '…' }) }}
        </template>
        <template v-else-if="providerChoice === 'github'">
          {{ t('githubSync.signedInAs', { user: sync.user?.login ?? '…' }) }}
        </template>
        <template v-else>{{ t('githubSync.tokenSavedTitle') }}</template>
      </div>

      <p v-if="!workspace.currentFolder" class="ghs-help">
        {{ t('githubSync.openFolderFirst') }}
      </p>

      <template v-else>
        <p class="ghs-help">{{ t('githubSync.linkHint') }}</p>

        <!-- E2EE toggle, applied to whichever link path the user chooses below. -->
        <div class="ghs-subblock">
          <label class="ghs-checkbox" style="margin-top: 6px;">
            <input v-model="enableE2ee" type="checkbox" />
            {{ t('githubSync.enableE2ee') }}
          </label>
          <p class="ghs-help">{{ t('githubSync.e2eeHint') }}</p>
        </div>

        <!-- Create new -->
        <div v-if="providerChoice === 'github'" class="ghs-subblock">
          <div class="ghs-sub-title">{{ t('githubSync.createNewTitle') }}</div>
          <div class="ghs-row">
            <input
              v-model="newRepoName"
              type="text"
              class="ghs-input"
              :placeholder="t('githubSync.newRepoPlaceholder')"
            />
          </div>
          <div class="ghs-row">
            <label class="ghs-checkbox">
              <input v-model="newRepoPrivate" type="checkbox" />
              {{ t('githubSync.privateRepo') }}
            </label>
          </div>
          <div class="ghs-row">
            <button
              class="ghs-btn ghs-btn--primary"
              :disabled="creatingRepo || !newRepoName.trim()"
              @click="createRepo"
            >
              {{ creatingRepo ? t('githubSync.creatingRepo') : t('githubSync.createAndLinkBtn') }}
            </button>
          </div>
        </div>

        <!-- Gitea — repo picker (token ready) -->
        <div v-if="providerChoice === 'gitea' && giteaStep === 'ready'" class="ghs-subblock">
          <div class="ghs-sub-title">{{ t('githubSync.giteaSignedInAs', { user: sync.giteaUser?.login ?? '…' }) }}</div>

          <!-- Create new repo on Gitea -->
          <div class="ghs-subblock" style="border: none; padding-top: 0;">
            <div class="ghs-sub-title">{{ t('githubSync.createNewTitle') }}</div>
            <div class="ghs-row">
              <input
                v-model="giteaRepoName"
                type="text"
                class="ghs-input"
                :placeholder="t('githubSync.newRepoPlaceholder')"
              />
            </div>
            <div class="ghs-row">
              <label class="ghs-checkbox">
                <input v-model="giteaRepoPrivate" type="checkbox" />
                {{ t('githubSync.privateRepo') }}
              </label>
            </div>
            <div class="ghs-row">
              <button
                class="ghs-btn ghs-btn--primary"
                :disabled="giteaCreatingRepo || !giteaRepoName.trim()"
                @click="createGiteaRepoAction"
              >
                {{ giteaCreatingRepo ? t('githubSync.creatingRepo') : t('githubSync.createAndLinkBtn') }}
              </button>
            </div>
          </div>

          <!-- Pick existing repo on Gitea -->
          <div class="ghs-subblock">
            <div class="ghs-sub-title">{{ t('githubSync.pickExistingTitle') }}</div>
            <div v-if="sync.giteaLoading" class="ghs-help">{{ t('githubSync.loadingRepos') }}</div>
            <div v-else-if="!sync.giteaRepos.length" class="ghs-help">
              {{ t('githubSync.noReposFound') }}
              <button class="ghs-btn ghs-btn--small" @click="refreshGiteaRepos">{{ t('githubSync.refreshRepos') }}</button>
            </div>
            <ul v-else class="ghs-repolist">
              <li v-for="r in sync.giteaRepos" :key="r.full_name" class="ghs-repolist__item">
                <div class="ghs-repolist__meta">
                  <span class="ghs-repolist__name">{{ r.full_name }}</span>
                  <span v-if="r.private" class="ghs-repolist__pill">{{ t('githubSync.privateBadge') }}</span>
                </div>
                <button
                  class="ghs-btn ghs-btn--small"
                  :disabled="giteaLinking"
                  @click="linkGiteaRepo(r.clone_url)"
                >
                  {{ t('githubSync.linkBtn') }}
                </button>
              </li>
            </ul>

            <!-- Paste clone URL fallback -->
            <div class="ghs-subblock">
              <div class="ghs-sub-title">{{ t('githubSync.giteaCloneUrlTitle') }}</div>
              <div class="ghs-row">
                <input
                  v-model="giteaCloneUrl"
                  type="text"
                  class="ghs-input ghs-input--mono"
                  placeholder="https://gitea.com/owner/repo.git"
                />
              </div>
              <div class="ghs-row">
                <button
                  class="ghs-btn ghs-btn--primary"
                  :disabled="linking || !giteaCloneUrl.trim()"
                  @click="linkGiteaClone"
                >
                  {{ t('githubSync.linkBtn') }}
                </button>
              </div>
            </div>
          </div>

          <div class="ghs-row">
            <button class="ghs-btn ghs-btn--ghost" @click="clearGiteaToken">
              {{ t('githubSync.signOutBtn') }}
            </button>
            <button class="ghs-btn ghs-btn--ghost" @click="refreshGiteaRepos">
              {{ t('githubSync.refreshRepos') }}
            </button>
          </div>
        </div>

        <!-- Pick existing (GitHub only — repo list API is GitHub-shaped) -->
        <div v-if="providerChoice === 'github'" class="ghs-subblock">
          <div class="ghs-sub-title">{{ t('githubSync.pickExistingTitle') }}</div>
          <div v-if="sync.loading" class="ghs-help">{{ t('githubSync.loadingRepos') }}</div>
          <div v-else-if="!sync.repos.length" class="ghs-help">
            {{ t('githubSync.noReposFound') }}
            <button class="ghs-btn ghs-btn--small" @click="refreshRepos">{{ t('githubSync.refreshRepos') }}</button>
          </div>
          <ul v-else class="ghs-repolist">
            <li v-for="r in sync.repos" :key="r.full_name" class="ghs-repolist__item">
              <div class="ghs-repolist__meta">
                <span class="ghs-repolist__name">{{ r.full_name }}</span>
                <span v-if="r.private" class="ghs-repolist__pill">{{ t('githubSync.privateBadge') }}</span>
              </div>
              <button
                class="ghs-btn ghs-btn--small"
                :disabled="linking"
                @click="link(r.clone_url)"
              >
                {{ t('githubSync.linkBtn') }}
              </button>
            </li>
          </ul>
        </div>

        <div v-if="providerChoice === 'github'" class="ghs-row">
          <button class="ghs-btn ghs-btn--ghost" @click="clearToken">
            {{ t('githubSync.signOutBtn') }}
          </button>
          <button class="ghs-btn ghs-btn--ghost" @click="refreshRepos">
            {{ t('githubSync.refreshRepos') }}
          </button>
        </div>
      </template>
    </div>

    <!-- ──────────────────────────────────────────────────────────────── -->
    <!-- State 3: linked — status + actions                               -->
    <!-- ──────────────────────────────────────────────────────────────── -->
    <div v-else class="ghs-card ghs-card--linked">
      <div class="ghs-card__title">
        {{ t('githubSync.linkedTitle', { repo: linkedRepoLabel }) }}
      </div>

      <div class="ghs-status">
        <div>
          <span class="ghs-dot" :class="sync.status?.dirty ? 'ghs-dot--warn' : 'ghs-dot--ok'"></span>
          <span v-if="sync.status?.dirty">{{ t('githubSync.statusDirty') }}</span>
          <span v-else>{{ t('githubSync.statusClean') }}</span>
        </div>
        <div v-if="(sync.status?.ahead ?? 0) > 0" class="ghs-status__pill">
          ↑ {{ sync.status?.ahead }} {{ t('githubSync.ahead') }}
        </div>
        <div v-if="(sync.status?.behind ?? 0) > 0" class="ghs-status__pill">
          ↓ {{ sync.status?.behind }} {{ t('githubSync.behind') }}
        </div>
        <div v-if="sync.hasConflicts" class="ghs-status__pill ghs-status__pill--err">
          {{ sync.status?.conflicts.length }} {{ t('githubSync.conflictsBadge') }}
        </div>
      </div>

      <div class="ghs-timestamps">
        <div>{{ t('githubSync.lastPush') }}: {{ fmtAgo(sync.status?.last_push_at ?? null) }}</div>
        <div>{{ t('githubSync.lastPull') }}: {{ fmtAgo(sync.status?.last_pull_at ?? null) }}</div>
      </div>

      <div class="ghs-row" style="margin-bottom: 8px;">
        <input
          v-model="commitMsg"
          type="text"
          class="ghs-input"
          :placeholder="t('githubSync.commitMsgPlaceholder')"
          style="flex: 1;"
        />
      </div>
      <div class="ghs-row">
        <button
          class="ghs-btn ghs-btn--primary"
          :disabled="sync.pushing || sync.pulling || sync.hasConflicts || !commitMsg.trim()"
          @click="pushNow"
        >
          {{ sync.pushing ? t('githubSync.pushing') : t('githubSync.pushNow') }}
        </button>
        <button
          class="ghs-btn"
          :disabled="sync.pushing || sync.pulling"
          @click="pullNow"
        >
          {{ sync.pulling ? t('githubSync.pulling') : t('githubSync.pullNow') }}
        </button>
      </div>

      <!-- v3.0 — upgrade plaintext-linked workspace to E2EE. Closed-by-default
           card; clicking expands to passphrase + confirmation form.
           This matches the user mental model: "I'm linked already, I want
           to encrypt now" — no need to unlink + relink. -->
      <div v-if="!sync.status?.encrypted && !upgradeOpen" class="ghs-upgrade-row">
        <span class="ghs-badge-tag ghs-badge-tag--e2ee">E2EE</span>
        <div class="ghs-upgrade-row__copy">
          <strong>{{ t('githubSync.upgradeRowTitle') }}</strong>
          <p>{{ t('githubSync.upgradeRowBody') }}</p>
        </div>
        <button class="ghs-btn" @click="startE2eeUpgrade">
          {{ t('githubSync.upgradeRowBtn') }}
        </button>
      </div>

      <div v-if="!sync.status?.encrypted && upgradeOpen" class="ghs-subblock ghs-upgrade-form">
        <div class="ghs-sub-title">{{ t('githubSync.upgradeFormTitle') }}</div>
        <p class="ghs-help">{{ t('githubSync.upgradeFormBody') }}</p>
        <div class="ghs-warn">{{ t('githubSync.upgradeForcePushWarning') }}</div>
        <div class="ghs-row">
          <input
            v-model="upgradePassphrase"
            type="password"
            autocomplete="new-password"
            class="ghs-input"
            :placeholder="t('githubSync.upgradePassphrasePlaceholder')"
          />
        </div>
        <div class="ghs-row">
          <input
            v-model="upgradeConfirm"
            type="password"
            autocomplete="new-password"
            class="ghs-input"
            :placeholder="t('githubSync.upgradeConfirmPlaceholder')"
          />
        </div>
        <label class="ghs-checkbox" style="margin-top: 4px;">
          <input v-model="upgradeAcknowledged" type="checkbox" />
          {{ t('githubSync.upgradeAcknowledge') }}
        </label>
        <div class="ghs-row" style="margin-top: 4px;">
          <button class="ghs-btn ghs-btn--ghost" :disabled="upgrading" @click="cancelE2eeUpgrade">
            {{ t('githubSync.upgradeCancelBtn') }}
          </button>
          <button
            class="ghs-btn ghs-btn--primary"
            :disabled="upgrading || !upgradePassphrase || !upgradeConfirm || !upgradeAcknowledged"
            @click="commitE2eeUpgrade"
          >
            {{ upgrading ? t('githubSync.upgradeRunning') : t('githubSync.upgradeCommitBtn') }}
          </button>
        </div>
      </div>

      <!-- v2.6.3 — E2EE passphrase prompt. Only visible when this
           workspace is linked WITH encryption on. -->
      <div v-if="sync.status?.encrypted" class="ghs-subblock">
        <div class="ghs-sub-title">{{ t('githubSync.e2eeSection') }}</div>
        <!-- C05 — this device's own key state (crypto_status.has_key).
             The link being "encrypted" doesn't mean THIS device can
             decrypt: a freshly linked device has no passphrase yet and
             pulls land as ciphertext until it sets one. -->
        <p v-if="localCrypto" class="ghs-help">
          <template v-if="localCrypto.has_key">
            {{ t('githubSync.localKeySet') }}
          </template>
          <template v-else>
            <span style="color: #b45309;">⚠ {{ t('githubSync.localKeyMissing') }}</span>
          </template>
        </p>
        <p class="ghs-help">{{ t('githubSync.e2eePromptHint') }}</p>
        <div class="ghs-row">
          <input
            v-model="passphraseInput"
            type="password"
            autocomplete="new-password"
            class="ghs-input"
            :placeholder="t('githubSync.passphrasePlaceholder')"
          />
        </div>
        <div class="ghs-row">
          <button
            class="ghs-btn ghs-btn--primary"
            :disabled="passphraseSaving || !passphraseInput"
            @click="savePassphrase"
          >
            {{ passphraseSaving ? t('githubSync.passphraseSaving') : t('githubSync.passphraseSaveBtn') }}
          </button>
          <button class="ghs-btn" :disabled="decrypting" @click="decryptNow">
            {{ decrypting ? t('githubSync.decrypting') : t('githubSync.decryptBtn') }}
          </button>
        </div>
      </div>

      <details class="ghs-details" :open="showAdvanced">
        <summary @click.prevent="showAdvanced = !showAdvanced">
          {{ t('githubSync.advanced') }}
        </summary>
        <div class="ghs-advanced">
          <label class="ghs-checkbox">
            <input
              type="checkbox"
              :checked="sync.status?.auto_push ?? false"
              @change="setAutoPush(($event.target as HTMLInputElement).checked)"
            />
            {{ t('githubSync.autoPushLabel') }}
          </label>
          <p class="ghs-help">{{ t('githubSync.autoPushHint') }}</p>

          <label class="ghs-row" style="align-items: center;">
            <span class="ghs-help" style="margin-right: 8px;">{{ t('githubSync.autoPullLabel') }}:</span>
            <select
              :value="String(sync.status?.auto_pull_minutes ?? 0)"
              @change="setAutoPullMinutes(parseInt(($event.target as HTMLSelectElement).value, 10))"
              class="ghs-select"
            >
              <option value="0">{{ t('githubSync.autoPullOff') }}</option>
              <option value="5">5 {{ t('githubSync.minutes') }}</option>
              <option value="15">15 {{ t('githubSync.minutes') }}</option>
              <option value="30">30 {{ t('githubSync.minutes') }}</option>
              <option value="60">60 {{ t('githubSync.minutes') }}</option>
            </select>
          </label>
          <p class="ghs-help">{{ t('githubSync.autoPullHint') }}</p>

          <div class="ghs-row" style="margin-top: 10px;">
            <button class="ghs-btn ghs-btn--ghost" @click="unlink">
              {{ t('githubSync.unlinkBtn') }}
            </button>
            <button class="ghs-btn ghs-btn--ghost" @click="clearToken">
              {{ t('githubSync.signOutBtn') }}
            </button>
          </div>
        </div>
      </details>
    </div>

    <p v-if="sync.lastError && !sync.lastError.includes('invoke')" class="ghs-error">{{ sync.lastError }}</p>
  </div>
</template>

<style scoped>
@import './settings/settings-common.css';

.ghs-group {
  margin-bottom: 12px;
}
.ghs-subhint-row {
  padding: 0 14px 10px;
}
.ghs-badge-tag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 2px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--accent) 15%, transparent);
  color: var(--accent);
  border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  flex-shrink: 0;
  margin-top: 1px;
}
.ghs-badge-tag--warn {
  background: color-mix(in srgb, var(--danger, #e5484d) 15%, transparent);
  color: var(--danger, #e5484d);
  border-color: color-mix(in srgb, var(--danger, #e5484d) 30%, transparent);
}
.ghs-badge-tag--e2ee {
  background: color-mix(in srgb, #10b981 15%, transparent);
  color: #10b981;
  border-color: color-mix(in srgb, #10b981 30%, transparent);
}

.ghs-card {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 14px;
  background: var(--bg-elev);
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 8px;
}
.ghs-card--linked {
  border-color: color-mix(in srgb, var(--accent) 50%, var(--border));
}
.ghs-card__title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}
.ghs-sub-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  margin: 6px 0 4px;
}
.ghs-subblock {
  border-top: 1px dashed color-mix(in srgb, var(--border) 60%, transparent);
  padding-top: 8px;
}
.ghs-help {
  font-size: 11px;
  color: var(--text-faint);
  margin: 0;
  line-height: 1.45;
}
.ghs-fineprint {
  font-size: 10.5px;
  color: var(--text-faint);
  margin: 0;
  line-height: 1.4;
}
.ghs-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}
.ghs-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 4px 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  border-radius: 4px;
  font-size: 12px;
  outline: none;
  box-sizing: border-box;
}
.ghs-input:focus {
  border-color: var(--accent);
}
.ghs-input--mono {
  font-family: 'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace;
  font-size: 11.5px;
}
.ghs-select {
  height: 30px;
  padding: 2px 28px 2px 10px;
  border: 1px solid color-mix(in srgb, var(--border) 92%, transparent);
  background-color: color-mix(in srgb, var(--bg-elev) 72%, var(--bg));
  color: var(--text);
  border-radius: 8px;
  font-size: 12px;
  outline: none;
  box-sizing: border-box;
}
.ghs-select:focus {
  border-color: var(--accent);
}
.ghs-checkbox {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text);
  cursor: pointer;
  user-select: none;
}
.ghs-btn {
  height: 28px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  padding: 0 10px;
  font-size: 11.5px;
  border-radius: 4px;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.12s ease;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.ghs-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--accent);
}
.ghs-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.ghs-btn--primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-text, #000);
  font-weight: 500;
}
.ghs-btn--primary:hover:not(:disabled) {
  filter: brightness(1.05);
}
.ghs-btn--ghost {
  background: transparent;
  color: var(--text-muted);
  border-color: transparent;
}
.ghs-btn--ghost:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text);
}
.ghs-btn--small {
  height: 24px;
  padding: 0 8px;
  font-size: 10.5px;
}
.ghs-status {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  font-size: 12px;
  color: var(--text-muted);
}
.ghs-status > div {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.ghs-status__pill {
  padding: 2px 8px;
  border: 1px solid var(--border);
  border-radius: 10px;
  font-size: 11px;
  color: var(--text-muted);
}
.ghs-status__pill--err {
  border-color: var(--danger, #e5484d);
  color: var(--danger, #e5484d);
}
.ghs-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  display: inline-block;
}
.ghs-dot--ok {
  background: #22c55e;
}
.ghs-dot--warn {
  background: #f59e0b;
}
.ghs-timestamps {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 11px;
  color: var(--text-faint);
}
.ghs-details {
  margin-top: 4px;
}
.ghs-details summary {
  font-size: 11px;
  color: var(--text-muted);
  cursor: pointer;
  user-select: none;
}
.ghs-details summary:hover {
  color: var(--text);
}
.ghs-advanced {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
}
.ghs-repolist {
  list-style: none;
  padding: 0;
  margin: 0;
  max-height: 200px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 4px;
}
.ghs-repolist__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
  font-size: 12px;
}
.ghs-repolist__item:last-child {
  border-bottom: none;
}
.ghs-repolist__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ghs-repolist__name {
  color: var(--text);
  font-family: 'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ghs-repolist__pill {
  font-size: 9px;
  padding: 1px 5px;
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--text-faint);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.ghs-error {
  font-size: 11px;
  color: var(--danger, #e5484d);
  margin: 4px 0 0;
  word-break: break-all;
}
.ghs-upgrade-row {
  display: flex;
  gap: 10px;
  align-items: center;
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 25%, transparent);
  border-radius: 6px;
  padding: 8px 12px;
  margin-top: 8px;
}
.ghs-upgrade-row__copy {
  flex: 1;
  min-width: 0;
}
.ghs-upgrade-row__copy strong {
  display: block;
  font-size: 12px;
  color: var(--text);
  margin-bottom: 2px;
}
.ghs-upgrade-row__copy p {
  margin: 0;
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.45;
}
.ghs-upgrade-form {
  border-top: 1px dashed var(--border);
  padding-top: 8px;
  margin-top: 8px;
}
.ghs-warn {
  font-size: 11px;
  color: #b45309;
  background: rgba(245, 158, 11, 0.1);
  border-left: 3px solid #f59e0b;
  padding: 6px 10px;
  border-radius: 4px;
  line-height: 1.45;
  margin: 4px 0;
}
.ghs-keychain-hint {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 25%, transparent);
  border-radius: 6px;
  padding: 8px 12px;
  margin: 0 0 8px;
}
.ghs-keychain-hint strong {
  display: block;
  font-size: 12px;
  color: var(--text);
  margin-bottom: 2px;
}
.ghs-keychain-hint p {
  margin: 0;
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.5;
}
/* Token-expired warning banner */
.ghs-authwarn {
  display: flex;
  gap: 10px;
  align-items: center;
  background: color-mix(in srgb, var(--danger, #e5484d) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--danger, #e5484d) 35%, transparent);
  border-radius: 6px;
  padding: 8px 12px;
  margin: 0 0 8px;
}
.ghs-authwarn__body {
  flex: 1;
}
.ghs-authwarn__body strong {
  display: block;
  font-size: 12px;
  color: var(--text);
  margin-bottom: 2px;
}
.ghs-authwarn__body p {
  margin: 0;
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.5;
}
</style>
