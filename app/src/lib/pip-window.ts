import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
// Deliberate raw `invoke` — this module IS the single facade for the pip_*
// family (+ pip_focus_main); see the tail note in lib/commands.ts. Its
// multi-step fallback chains key on each step's own try/catch, so re-routing
// through the bridge would add nothing but a second error surface.
import { invoke } from '@tauri-apps/api/core';

export const PIP_WINDOW_LABEL = 'solomd-pip-timer';

export const PIP_NORMAL_WIDTH = 268;
export const PIP_NORMAL_HEIGHT = 132;
export const PIP_MINI_WIDTH = 224;
export const PIP_MINI_HEIGHT = 48;

export function isNativePipAvailable(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function openPipFocusTimer(): Promise<'native' | 'inline'> {
  if (isNativePipAvailable()) {
    // 1. Try Rust command first
    try {
      await invoke('pip_timer_open');
      return 'native';
    } catch (e) {
      console.warn('[pip] Rust command pip_timer_open failed (dev hot-reload):', e);
    }

    // 2. Fallback to direct WebviewWindow creation in Tauri
    try {
      const existing = await WebviewWindow.getByLabel(PIP_WINDOW_LABEL);
      if (existing) {
        await existing.show();
        await existing.setFocus();
        return 'native';
      }
      const win = new WebviewWindow(PIP_WINDOW_LABEL, {
        url: '/?pipTimer=1',
        title: '猫步 MD — 猫步专注',
        width: PIP_NORMAL_WIDTH,
        height: PIP_NORMAL_HEIGHT,
        minWidth: 200,
        minHeight: PIP_MINI_HEIGHT,
        alwaysOnTop: true,
        decorations: false,
        resizable: false,
        skipTaskbar: true,
        shadow: false,
        transparent: true,
      });

      win.once('tauri://error', (err) => {
        console.warn('[pip] WebviewWindow creation error, falling back to inline floating capsule:', err);
        openInlineFloatingFallback();
      });
      return 'native';
    } catch (e) {
      console.warn('[pip] WebviewWindow fallback failed:', e);
    }
  }

  // 3. Browser / pure dev fallback: switch to draggable in-page floating capsule
  //    instead of spawning a browser popup window with OS title/address bars.
  openInlineFloatingFallback();
  return 'inline';
}

export async function closePipFocusTimer(): Promise<void> {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (isTauri) {
    // 1. First try Rust backend pip_timer_close (which calls win.destroy() natively)
    try {
      await invoke('pip_timer_close');
      return;
    } catch (e) {
      console.warn('[pip] invoke pip_timer_close failed:', e);
    }

    // 2. Try getCurrentWindow().close() (allowed by core:window:allow-close)
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const cur = getCurrentWindow();
      await cur.close();
      return;
    } catch (e) {
      console.warn('[pip] cur.close() failed:', e);
    }

    // 3. Try getCurrentWindow().destroy()
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const cur = getCurrentWindow();
      await cur.destroy();
      return;
    } catch (e) {
      console.warn('[pip] cur.destroy() failed:', e);
    }

    // 4. Try WebviewWindow by label
    try {
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
      const win = await WebviewWindow.getByLabel(PIP_WINDOW_LABEL);
      if (win) {
        await win.destroy();
        return;
      }
    } catch (e) {
      console.warn('[pip] WebviewWindow.getByLabel failed:', e);
    }

    return;
  }

  // Only in real web browser:
  if (typeof window !== 'undefined') {
    window.close();
  }
}

export async function resizePipFocusTimer(mini: boolean): Promise<void> {
  const isTauri = isNativePipAvailable();
  const width = mini ? PIP_MINI_WIDTH : PIP_NORMAL_WIDTH;
  const height = mini ? PIP_MINI_HEIGHT : PIP_NORMAL_HEIGHT;

  if (isTauri) {
    // 1. Try Rust command
    try {
      await invoke('pip_timer_resize', { mini });
      return;
    } catch {}

    // 2. Try getCurrentWindow
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const { LogicalSize } = await import('@tauri-apps/api/dpi');
      const cur = getCurrentWindow();
      await cur.setSize(new LogicalSize(width, height));
      return;
    } catch (e) {
      console.warn('[pip] setSize failed:', e);
    }
  }

  if (typeof window !== 'undefined' && typeof window.resizeTo === 'function') {
    try {
      window.resizeTo(width, height);
    } catch {}
  }
}

export async function focusMainWindow(): Promise<void> {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (isTauri) {
    try {
      await invoke('pip_focus_main');
      return;
    } catch {}

    try {
      const main = await WebviewWindow.getByLabel('main');
      if (main) {
        if (await main.isMinimized()) {
          await main.unminimize();
        }
        await main.show();
        await main.setFocus();
        return;
      }
    } catch {}
  }

  if (typeof window !== 'undefined' && window.opener) {
    try {
      (window.opener as Window).focus();
    } catch {}
  }
}

function openInlineFloatingFallback() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('solomd:open-pomodoro', { detail: { mini: true } }));
}
