/**
 * F3 Daily Notes — open or create a daily note file for any date.
 *
 * Workflow:
 *   1. Resolve `<workspace>/<dailyNotesFolder>/<formatted>.md`.
 *   2. If the file already exists, open it.
 *   3. Otherwise materialize the configured template (or the built-in
 *      `defaultDailyTemplate` if the user left the setting empty), write it,
 *      then open the new file in the current window.
 *
 * We go through `writeBinaryFile` (lib/commands.ts → the `write_binary_file`
 * Tauri command) to create the file because it also creates any missing
 * parent directory (which the plain note write does not). For an existence
 * check we attempt `readNote` first — cheaper than wiring a dedicated
 * `file_exists` Tauri command and good enough for daily notes.
 *
 * The settings fields (`dailyNotesFolder`, `dailyNotesFormat`,
 * `dailyNotesTemplate`) are read from `useSettingsStore`. The parent harness
 * is responsible for adding them — see SUMMARY.md for the contract.
 */

import { sep } from '@tauri-apps/api/path';
import { readNote, writeBinaryFile } from '../lib/commands';
import { useFiles } from './useFiles';
import { useWorkspaceStore } from '../stores/workspace';
import { useSettingsStore } from '../stores/settings';
import { useToastsStore } from '../stores/toasts';
import { useI18n } from '../i18n';
import {
  formatDailyFilename,
  applyTemplate,
  defaultDailyTemplate,
} from '../lib/daily-notes';

const DEFAULT_FOLDER = 'Daily';
const DEFAULT_FORMAT = 'YYYY-MM-DD.md';

interface DailySettings {
  dailyNotesFolder: string;
  dailyNotesFormat: string;
  dailyNotesTemplate: string;
}

/**
 * Pluck Daily-Notes settings off the settings store, defaulting whatever
 * isn't there yet (the parent harness adds these fields, but this composable
 * also has to function before that's wired up).
 */
function readDailySettings(): DailySettings {
  const s = useSettingsStore() as unknown as Record<string, unknown>;
  const folder = typeof s.dailyNotesFolder === 'string' ? s.dailyNotesFolder : '';
  const format = typeof s.dailyNotesFormat === 'string' ? s.dailyNotesFormat : '';
  const template = typeof s.dailyNotesTemplate === 'string' ? s.dailyNotesTemplate : '';
  return {
    dailyNotesFolder: folder.trim() || DEFAULT_FOLDER,
    dailyNotesFormat: format.trim() || DEFAULT_FORMAT,
    dailyNotesTemplate: template,
  };
}

import { isTauri } from '../lib/platform';
import { useTabsStore } from '../stores/tabs';

function joinPath(...parts: string[]): string {
  // `sep()` is a string accessor on @tauri-apps/api/path. On macOS/Linux it's
  // '/', on Windows '\\'. We strip leading/trailing separators on inner parts
  // so user-typed `Daily/` or `/Daily` both work.
  let s = '/';
  try {
    s = sep();
  } catch {
    s = '/';
  }
  return parts
    .filter((p) => !!p)
    .map((p, i) => {
      if (i === 0) return p.replace(/[/\\]+$/g, '');
      return p.replace(/^[/\\]+/g, '').replace(/[/\\]+$/g, '');
    })
    .join(s);
}

function shiftDate(date: Date, days: number): Date {
  const d = new Date(date.getTime());
  d.setDate(d.getDate() + days);
  return d;
}

function stem(filename: string): string {
  return filename.replace(/\.[^.]+$/, '');
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await readNote(path);
    return true;
  } catch {
    return false;
  }
}

export function useDailyNotes() {
  const files = useFiles();
  const workspace = useWorkspaceStore();
  const settings = useSettingsStore();
  const toasts = useToastsStore();
  const { lang, t } = useI18n();

  function ensureEditableMode() {
    if (settings.viewMode === 'reading') {
      settings.setTripleMode('edit');
    }
  }

  /**
   * Resolve `(folder, fullPath, filename)` for a given date based on current
   * settings + workspace folder. Returns null if there is no workspace open.
   */
  function resolveDailyPath(date: Date): {
    folder: string;
    filename: string;
    fullPath: string;
  } | null {
    const ws = workspace.currentFolder;
    if (!ws) return null;
    const cfg = readDailySettings();
    const filename = formatDailyFilename(date, cfg.dailyNotesFormat);
    const dir = joinPath(ws, cfg.dailyNotesFolder);
    const fullPath = joinPath(dir, filename);
    return { folder: dir, filename, fullPath };
  }

  async function openDateNote(date: Date): Promise<void> {
    const tabs = useTabsStore();
    const cfg = readDailySettings();
    const filename = formatDailyFilename(date, cfg.dailyNotesFormat);
    const tmpl = cfg.dailyNotesTemplate.trim()
      ? cfg.dailyNotesTemplate
      : defaultDailyTemplate(lang.value === 'zh' ? 'zh' : 'en');
    const prevStem = stem(formatDailyFilename(shiftDate(date, -1), cfg.dailyNotesFormat));
    const nextStem = stem(formatDailyFilename(shiftDate(date, 1), cfg.dailyNotesFormat));
    const body = applyTemplate(tmpl, date, prevStem, nextStem);

    const openDraftTab = () => {
      const existing = tabs.tabs.find((tab) => tab.fileName === filename);
      if (existing) {
        tabs.activeId = existing.id;
      } else {
        tabs.newTab({ fileName: filename, content: body });
      }
      ensureEditableMode();
    };

    if (!isTauri()) {
      openDraftTab();
      return;
    }

    const resolved = resolveDailyPath(date);
    if (!resolved) {
      openDraftTab();
      toasts.info(t('toast.dailyNotesNeedFolder'));
      return;
    }
    const { fullPath } = resolved;

    if (await fileExists(fullPath)) {
      await files.openPath(fullPath, { bypassNewWindow: true });
      ensureEditableMode();
      return;
    }

    try {
      // `writeBinaryFile` (not `writeNote`) because it creates missing
      // parent directories for us on the Rust side.
      const bytes = Array.from(new TextEncoder().encode(body));
      await writeBinaryFile(fullPath, bytes);
    } catch (e) {
      toasts.error(t('toast.dailyNoteCreateFailed', { name: filename, error: String(e) }));
      return;
    }

    await files.openPath(fullPath, { bypassNewWindow: true });
    ensureEditableMode();
  }

  async function openTodayNote(): Promise<void> {
    return openDateNote(new Date());
  }

  async function openYesterday(): Promise<void> {
    return openDateNote(shiftDate(new Date(), -1));
  }

  async function openTomorrow(): Promise<void> {
    return openDateNote(shiftDate(new Date(), 1));
  }

  return {
    openDateNote,
    openTodayNote,
    openYesterday,
    openTomorrow,
    resolveDailyPath,
  };
}
