/**
 * Raw localStorage access for the persisted settings blob.
 *
 * The key was renamed `solomd.settings.v1` → `catstep.settings.v1`
 * mid-life, and readers that must run before the Pinia settings store
 * hydrates (tabs/tiles session restore, Slideshow locale pick) used to
 * inline `localStorage.getItem('solomd.settings.v1')` — they kept
 * reading the stale legacy blob (or nothing, on fresh installs) while
 * the store wrote only the new key, so toggles like "restore previous
 * session" silently stopped surviving a restart.
 *
 * Every pre-hydration reader goes through `readPersistedSettings()`
 * here. The settings store's own `load()` uses the same lookup and, on
 * first launch, migrates the legacy blob to the new key and removes it,
 * so the legacy fallback below is a one-launch affair, not a permanent
 * fork.
 */

/** Current settings localStorage key. The only key anything should
 *  write (the settings store's `persist()` writes here). */
export const SETTINGS_LS_KEY = 'catstep.settings.v1';

/** Pre-rename key. Read as a fallback for the one launch before the
 *  settings store's migration moves the blob over and deletes it —
 *  never written. */
export const LEGACY_SETTINGS_LS_KEY = 'solomd.settings.v1';

/** One-shot flag written right before an in-app update restarts the app so the
 *  post-update launch always restores open tabs, split panes and unsaved drafts
 *  even when the user disabled `restoreSession` in Settings. */
export const UPDATE_RESTORE_LS_KEY = 'catstep.updateSessionRestore.v1';

let bootUpdateRestoreCached: boolean | null = null;

function isAuxWindow(): boolean {
  try {
    const label = (globalThis as any).window?.__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
    return typeof label === 'string' && label.startsWith('solomd-window-');
  } catch {
    return false;
  }
}

/** Consume the one-shot post-update session restore flag once per main-window boot.
 *  Cached in memory so both `tabs` and `tiles` stores observe the same result
 *  during startup initialization, while subsequent normal launches return false. */
export function consumeBootUpdateRestore(): boolean {
  if (isAuxWindow()) return false;
  if (bootUpdateRestoreCached === null) {
    let matched = false;
    try {
      matched = localStorage.getItem(UPDATE_RESTORE_LS_KEY) === '1';
      if (matched) {
        localStorage.removeItem?.(UPDATE_RESTORE_LS_KEY);
      }
    } catch {}
    bootUpdateRestoreCached = matched;
  }
  return bootUpdateRestoreCached;
}

/** Whether startup should restore persisted tabs and split panes. Always
 *  consumes any pending post-update restore flag first so it never lingers. */
export function shouldRestoreSessionOnBoot(): boolean {
  const forcedByUpdate = consumeBootUpdateRestore();
  if (forcedByUpdate) return true;
  const s = readPersistedSettings();
  if (s && typeof s.restoreSession === 'boolean') return s.restoreSession;
  return true;
}

/** Test-only helper to clear the per-boot cache between simulated launches. */
export function resetBootUpdateRestoreForTests(): void {
  bootUpdateRestoreCached = null;
}

/** Parsed persisted settings blob for pre-hydration readers, or null
 *  when nothing readable is stored. New key first, legacy key as
 *  fallback — the same lookup the settings store's `load()` performs —
 *  so an early reader never disagrees with what the store actually
 *  loaded. Callers narrow individual fields with typeof checks
 *  (tampered or older blobs are not trusted), mirroring `load()`. */
export function readPersistedSettings(): Record<string, unknown> | null {
  try {
    const raw =
      localStorage.getItem(SETTINGS_LS_KEY) || localStorage.getItem(LEGACY_SETTINGS_LS_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {}
  return null;
}
