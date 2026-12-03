/**
 * mermaid-lazy.ts — shared lazy accessor for the Mermaid module.
 *
 * Mermaid (~2.7 MB vendor chunk with the d3 family) used to be imported
 * statically by Editor.vue, Preview.vue and cm-live-blocks.ts, which pulled
 * it into the startup path of every window through the static
 * App → TileRoot → PaneHost → PaneContent → Editor/Preview chain. All call
 * sites now go through this module so the chunk loads on the first diagram
 * render instead of at boot.
 *
 * Mermaid's theme is module-global `initialize()` state, so it is tracked
 * here too: `requestMermaidTheme()` records the app theme (called at setup
 * and from theme watchers), and every `getMermaid()` applies the pending
 * theme before returning — including the first call, which triggers the
 * actual chunk load. Export paths that must render on a white page use
 * `getMermaidForcedTheme('default')`; the forced value updates the tracked
 * state so a later dark-mode render re-initializes correctly (previously
 * an export clobbered the editor's theme until the next theme-change event).
 */

import { isDarkTheme } from './themes';

type Mermaid = typeof import('mermaid')['default'];

export type MermaidApi = Mermaid;

let modPromise: Promise<Mermaid> | null = null;
// Theme requested by the app surfaces; applied to the module lazily.
let pendingTheme: 'dark' | 'default' | null = null;
// Theme actually applied via initialize() on the loaded module.
let appliedTheme: 'dark' | 'default' | null = null;

function loadMermaid(): Promise<Mermaid> {
  if (!modPromise) {
    modPromise = import('mermaid').then(
      (m) => (m as unknown as { default?: Mermaid }).default ?? (m as unknown as Mermaid),
    ).catch((err) => {
      modPromise = null;
      throw err;
    });
  }
  return modPromise;
}

let mermaidConfigQueue: Promise<unknown> = Promise.resolve();

function initMermaid(mermaid: Mermaid, theme: 'dark' | 'default'): void {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    theme,
  });
  appliedTheme = theme;
}

/** Record the app theme so the next (or already-running) load initializes with it. */
export function requestMermaidTheme(theme: string): void {
  pendingTheme = isDarkTheme(theme) ? 'dark' : 'default';
  if (modPromise) {
    void modPromise.then((mermaid) => {
      if (pendingTheme && pendingTheme !== appliedTheme) {
        initMermaid(mermaid, pendingTheme);
      }
    }).catch(() => {});
  }
}

/** Lazily loaded Mermaid with the app's current theme applied. */
export async function getMermaid(): Promise<Mermaid> {
  const mermaid = await loadMermaid();
  const wanted = pendingTheme ?? 'default';
  if (appliedTheme !== wanted) {
    initMermaid(mermaid, wanted);
  }
  return mermaid;
}

/**
 * Lazily loaded Mermaid forced to a specific theme (export paths render
 * diagrams on a white page regardless of app theme).
 */
export async function getMermaidForcedTheme(theme: 'dark' | 'default'): Promise<Mermaid> {
  const mermaid = await loadMermaid();
  initMermaid(mermaid, theme);
  return mermaid;
}

let mermaidSeqId = 0;

/**
 * Process all mermaid code blocks in a container and replace them with rendered SVGs.
 * Used across PDF export, image export, and system print.
 */
export async function processMermaidBlocks(container: HTMLElement): Promise<void> {
  const blocks = container.querySelectorAll('pre > code.language-mermaid');
  if (blocks.length === 0) return;
  const run = mermaidConfigQueue.catch(() => {}).then(async () => {
    const prevPending = pendingTheme;
    const mermaid = await getMermaidForcedTheme('default');
    try {
      for (const block of Array.from(blocks)) {
        const pre = block.parentElement as HTMLElement | null;
        if (!pre) continue;
        const code = (block.textContent || '').trim();
        const id = `mmd-${++mermaidSeqId}`;
        try {
          const { svg } = await mermaid.render(id, code);
          const wrap = document.createElement('div');
          wrap.className = 'mermaid-block';
          wrap.innerHTML = svg;
          pre.replaceWith(wrap);
        } catch (e) {
          const err = document.createElement('pre');
          err.textContent = `Mermaid error: ${(e as Error).message}`;
          pre.replaceWith(err);
        }
      }
    } finally {
      if (prevPending && prevPending !== appliedTheme) {
        initMermaid(mermaid, prevPending);
      }
    }
  });
  mermaidConfigQueue = run;
  return run;
}
