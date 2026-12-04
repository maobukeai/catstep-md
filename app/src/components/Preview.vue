<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import { requestMermaidTheme, getMermaid } from '../lib/mermaid-lazy';
import { openUrl } from '@tauri-apps/plugin-opener';
import { renderMarkdown, extractImageRoot } from '../lib/markdown';
import { findMathBlock, rebuildMathBlock, type MathBlockWrap } from '../lib/math-block';
import { plantumlSvgUrl } from '../lib/plantuml';
import { installSvgImageFallbacks, rewriteImageUrls } from '../lib/image-resolve';
import { openImageOverlay, type OverlayStrings } from '../lib/image-overlay';
import { toggleTaskLine } from '../lib/tasks';
import { svgToPngBlob, diagramBackground } from '../lib/mermaid-export';
import { pickSavePath } from '../lib/user-pick';
import { writeBinaryFile } from '../lib/commands';
import { useToastsStore } from '../stores/toasts';
import { useI18n } from '../i18n';
import { useSettingsStore } from '../stores/settings';
import { useTabsStore } from '../stores/tabs';
import { useFiles } from '../composables/useFiles';
import PreviewSearch from './PreviewSearch.vue';
import InPlaceTableToolbar from './InPlaceTableToolbar.vue';
import { attachCodeCopyButtons as attachSharedCodeCopyButtons } from '../lib/code-copy';
import { wrapScrollableTables, cleanupScrollableTables } from '../lib/markdown-layout';
import {
  findTableSpan,
  findTableAtCursor,
  getCellDocOffset,
  parseTable,
  performTableAction,
  type TableActionType,
  type TableAlign,
} from '../lib/markdown-table';
import { openTableEditor } from '../lib/table-editor-bus';
import { isDarkTheme } from '../lib/themes';

const props = withDefaults(
  defineProps<{
    source: string;
    filePath?: string;
    /**
     * v4.6 — id of the tab this preview renders. Needed to write back edits
     * (editable display-math) to the right tab via the store. Omitted in
     * read-only contexts (e.g. Slideshow), which disables in-place editing.
     */
    tabId?: string;
    /**
     * v2.4: which "skin" the rendered prose should use.
     *  - `default` — the standard editor preview pane (constrained max-width
     *    inside a sidebar, used in split / preview view modes).
     *  - `reading` — full-bleed serif reading mode (no chrome around it,
     *    centered prose, larger type, book-like spacing).
     */
    skin?: 'default' | 'reading';
    editableTables?: boolean;
  }>(),
  { skin: 'default', editableTables: true },
);
const emit = defineEmits<{
  (e: 'scroll-line', line: number): void;
}>();
const settings = useSettingsStore();
const tabs = useTabsStore();
const files = useFiles();
const { t } = useI18n();
const host = ref<HTMLDivElement | null>(null);
const searchOpen = ref(false);
const searchRef = ref<InstanceType<typeof PreviewSearch> | null>(null);

// ── Editable display math (double-click a $$…$$ formula to edit its LaTeX) ──
// C24 — block location + shape-preserving rebuild live in lib/math-block.ts
// (pure functions, unit-tested); this component only holds the popover state.
const mathEdit = ref<
  null | {
    fromLine: number;
    toLine: number;
    top: number;
    left: number;
    width: number;
    wrap: MathBlockWrap;
  }
>(null);
const mathDraft = ref('');
const mathTextarea = ref<HTMLTextAreaElement | null>(null);

function onPreviewDblClick(e: MouseEvent) {
  if (!props.tabId) return;
  const block = (e.target as HTMLElement).closest('.md-math-block') as HTMLElement | null;
  if (!block) return;
  const startLine = Number(block.getAttribute('data-source-line') || 0);
  if (!startLine) return;
  const found = findMathBlock(props.source || '', startLine);
  if (!found) return;
  e.preventDefault();
  e.stopPropagation();
  const rect = block.getBoundingClientRect();
  const popWidth = Math.min(Math.max(rect.width, 300), 620);
  const popHeight = 160;
  const top = rect.bottom + 6 + popHeight > window.innerHeight - 12
    ? Math.max(12, rect.top - popHeight - 6)
    : Math.max(12, rect.bottom + 6);
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - popWidth - 12));
  mathEdit.value = {
    fromLine: found.from,
    toLine: found.to,
    top,
    left,
    width: popWidth,
    wrap: found.wrap,
  };
  mathDraft.value = found.latex;
  nextTick(() => {
    mathTextarea.value?.focus();
    mathTextarea.value?.select();
  });
}

function saveMathEdit() {
  if (!mathEdit.value || !props.tabId) return;
  // C24 — rebuild in the user's original shape (one-line vs fenced, spacing,
  // blank lines) instead of forcing the three-line `$$\n…\n$$` form.
  const replacement = rebuildMathBlock(mathEdit.value.wrap, mathDraft.value);
  const lines = (props.source || '').split('\n');
  lines.splice(mathEdit.value.fromLine, mathEdit.value.toLine - mathEdit.value.fromLine + 1, ...replacement);
  tabs.setContent(props.tabId, lines.join('\n'));
  mathEdit.value = null;
}

function cancelMathEdit() {
  mathEdit.value = null;
}

function onMathKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.preventDefault(); cancelMathEdit(); }
  else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); saveMathEdit(); }
}

let mermaidIdSeq = 0;
let renderGeneration = 0;
let isUnmounted = false;
const previewMermaidCache = new Map<string, string>();
const PREVIEW_MERMAID_CACHE_MAX = 60;
let pendingDetailsState: boolean[] | null = null;
let pendingTableScrolls: number[] | null = null;

requestMermaidTheme(settings.theme);

const html = ref('');

const PREVIEW_RENDER_DEBOUNCE = 150;
let renderTimer: ReturnType<typeof setTimeout> | null = null;

const TASK_CHECKBOX_DISABLED_RE =
  /(<input class="task-list-item-checkbox[^"]*" type="checkbox"[^>]*?)\s+disabled=""/g;

function captureDomPreservationState(): void {
  if (!host.value) {
    pendingDetailsState = null;
    pendingTableScrolls = null;
    return;
  }
  const detailsEls = host.value.querySelectorAll('details');
  pendingDetailsState = detailsEls.length
    ? Array.from(detailsEls).map((d) => (d as HTMLDetailsElement).open)
    : null;
  const scrollers = host.value.querySelectorAll('.md-table-scroll');
  pendingTableScrolls = scrollers.length
    ? Array.from(scrollers).map((s) => (s as HTMLElement).scrollLeft)
    : null;
}

function restoreDomPreservationState(): void {
  if (!host.value) return;
  if (pendingDetailsState) {
    const detailsEls = host.value.querySelectorAll('details');
    for (let i = 0; i < Math.min(detailsEls.length, pendingDetailsState.length); i++) {
      (detailsEls[i] as HTMLDetailsElement).open = pendingDetailsState[i];
    }
    pendingDetailsState = null;
  }
  if (pendingTableScrolls) {
    const scrollers = host.value.querySelectorAll('.md-table-scroll');
    for (let i = 0; i < Math.min(scrollers.length, pendingTableScrolls.length); i++) {
      (scrollers[i] as HTMLElement).scrollLeft = pendingTableScrolls[i];
    }
    pendingTableScrolls = null;
  }
}

function renderPreviewNow(preserveUiState = false): void {
  if (preserveUiState) captureDomPreservationState();
  else {
    pendingDetailsState = null;
    pendingTableScrolls = null;
  }
  const source = props.source || '';
  const rendered = rewriteImageUrls(renderMarkdown(source), extractImageRoot(source), props.filePath);
  html.value = props.tabId
    ? rendered.replace(TASK_CHECKBOX_DISABLED_RE, '$1')
    : rendered;
}

function schedulePreviewRender(): void {
  if (renderTimer) clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    renderTimer = null;
    renderPreviewNow(true);
  }, PREVIEW_RENDER_DEBOUNCE);
}

watch(
  () => [props.source, props.filePath, settings.markdownHardBreaks, settings.markdownAutoNumberHeadings, settings.smartQuotes],
  (_newVal, oldVal) => {
    const switchedFile = oldVal === undefined || oldVal[1] !== _newVal[1];
    if (switchedFile) {
      if (renderTimer) {
        clearTimeout(renderTimer);
        renderTimer = null;
      }
      renderPreviewNow(false);
    } else {
      schedulePreviewRender();
    }
  },
  { immediate: true },
);

function copySourceLineAttr(fromEl: HTMLElement, blockEl: Element, toEl: HTMLElement): void {
  const line = blockEl.getAttribute('data-source-line') || fromEl.getAttribute('data-source-line');
  if (line) toEl.setAttribute('data-source-line', line);
}

function processPlantuml() {
  if (!host.value) return;
  if (!settings.plantumlEnabled || !settings.plantumlServer) return;
  const blocks = host.value.querySelectorAll(
    'pre > code.language-plantuml, pre > code.language-puml',
  );
  for (const block of Array.from(blocks)) {
    const pre = block.parentElement as HTMLElement | null;
    if (!pre || pre.dataset.rendered === '1') continue;
    pre.dataset.rendered = '1';
    const code = (block.textContent || '').trim();
    const wrap = document.createElement('div');
    wrap.className = 'plantuml-block';
    copySourceLineAttr(pre, block, wrap);
    const img = document.createElement('img');
    img.alt = 'PlantUML diagram';
    img.loading = 'lazy';
    img.src = plantumlSvgUrl(settings.plantumlServer, code);
    img.addEventListener('error', () => {
      const err = document.createElement('pre');
      err.className = 'plantuml-error';
      err.textContent = `PlantUML render failed (${settings.plantumlServer})\n\n${code}`;
      copySourceLineAttr(wrap, block, err);
      wrap.replaceWith(err);
    });
    wrap.appendChild(img);
    pre.replaceWith(wrap);
  }
}

async function processMermaid(gen: number) {
  if (!host.value || isUnmounted || gen !== renderGeneration) return;
  const blocks = host.value.querySelectorAll('pre > code.language-mermaid');
  if (blocks.length === 0) return;
  const themeKey = isDarkTheme(settings.theme) ? 'dark' : 'light';
  const uncached: Array<{ block: Element; pre: HTMLElement; code: string; cacheKey: string }> = [];
  for (const block of Array.from(blocks)) {
    const pre = block.parentElement as HTMLElement | null;
    if (!pre || pre.dataset.rendered === '1') continue;
    pre.dataset.rendered = '1';
    const code = (block.textContent || '').trim();
    const cacheKey = `${themeKey}\0${code}`;
    const cached = previewMermaidCache.get(cacheKey);
    if (cached) {
      previewMermaidCache.delete(cacheKey);
      previewMermaidCache.set(cacheKey, cached);
      const wrap = document.createElement('div');
      wrap.className = 'mermaid-block';
      copySourceLineAttr(pre, block, wrap);
      wrap.innerHTML = cached;
      pre.replaceWith(wrap);
    } else {
      uncached.push({ block, pre, code, cacheKey });
    }
  }
  if (uncached.length === 0) return;

  const mermaid = await getMermaid();
  if (isUnmounted || gen !== renderGeneration || !host.value) return;
  for (const { block, pre, code, cacheKey } of uncached) {
    if (isUnmounted || gen !== renderGeneration || !pre.isConnected) return;
    const id = `mmd-${++mermaidIdSeq}`;
    try {
      const { svg } = await mermaid.render(id, code);
      if (isUnmounted || gen !== renderGeneration || !pre.isConnected) return;
      previewMermaidCache.set(cacheKey, svg);
      if (previewMermaidCache.size > PREVIEW_MERMAID_CACHE_MAX) {
        previewMermaidCache.delete(previewMermaidCache.keys().next().value!);
      }
      const wrap = document.createElement('div');
      wrap.className = 'mermaid-block';
      copySourceLineAttr(pre, block, wrap);
      wrap.innerHTML = svg;
      pre.replaceWith(wrap);
    } catch (e) {
      if (isUnmounted || gen !== renderGeneration || !pre.isConnected) return;
      const err = document.createElement('pre');
      err.className = 'mermaid-error';
      copySourceLineAttr(pre, block, err);
      err.textContent = `Mermaid error: ${(e as Error).message}`;
      pre.replaceWith(err);
    }
  }
}

async function processWhiteboards(gen: number) {
  if (!host.value || isUnmounted || gen !== renderGeneration) return;
  const blocks = host.value.querySelectorAll('pre > code.language-tldraw');
  if (blocks.length === 0) return;
  const sourceSnapshot = props.source || '';
  const list = Array.from(blocks);
  const { boardToSvg } = await import('../lib/tldraw-runtime');
  if (isUnmounted || gen !== renderGeneration || !host.value) return;
  const { findTldrawFences } = await import('../lib/tldraw-board');
  if (isUnmounted || gen !== renderGeneration || !host.value) return;
  const fences = findTldrawFences(sourceSnapshot);
  const theme = {
    colorScheme: (isDarkTheme(settings.theme) ? 'dark' : 'light') as 'dark' | 'light',
    locale: settings.language || 'en',
  };
  for (let idx = 0; idx < list.length; idx++) {
    if (isUnmounted || gen !== renderGeneration) return;
    const block = list[idx];
    const pre = block.parentElement as HTMLElement | null;
    if (!pre || !pre.isConnected || pre.dataset.rendered === '1') continue;
    pre.dataset.rendered = '1';
    const snapshot = (block.textContent || '').trim();
    const fence = fences[idx];
    const wrap = document.createElement('div');
    wrap.className = 'whiteboard-block';
    copySourceLineAttr(pre, block, wrap);
    const makeEditable = (svg: string) => {
      wrap.innerHTML = svg;
      if (fence && props.tabId) {
        wrap.classList.add('whiteboard-block--clickable');
        wrap.setAttribute('role', 'button');
        wrap.setAttribute('tabindex', '0');
        wrap.title = t('whiteboard.openFull');
        const openFull = () => {
          window.dispatchEvent(
            new CustomEvent('solomd:whiteboard-open', {
              detail: { boardId: fence.boardId, tabId: props.tabId, snapshot: fence.snapshot },
            }),
          );
        };
        wrap.addEventListener('click', openFull);
        wrap.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            openFull();
          }
        });
      }
    };
    try {
      const svg = await boardToSvg(snapshot, theme);
      if (isUnmounted || gen !== renderGeneration || !pre.isConnected) return;
      if (svg) {
        makeEditable(svg);
      } else {
        wrap.classList.add('whiteboard-block--empty');
        wrap.textContent = t('whiteboard.empty');
      }
      pre.replaceWith(wrap);
    } catch {
      if (isUnmounted || gen !== renderGeneration || !pre.isConnected) return;
      wrap.classList.add('whiteboard-block--empty');
      wrap.textContent = t('whiteboard.loadFailed');
      pre.replaceWith(wrap);
    }
  }
}

async function runPostRender() {
  const gen = ++renderGeneration;
  await nextTick();
  if (isUnmounted || gen !== renderGeneration || !host.value) return;
  wrapScrollableTables(host.value, t('tableEditor.heading'));
  restoreDomPreservationState();
  processPlantuml();
  await processMermaid(gen);
  if (isUnmounted || gen !== renderGeneration) return;
  await processWhiteboards(gen);
  if (isUnmounted || gen !== renderGeneration) return;
  attachImageOverlayHandlers();
  attachCodeCopyButtons();
}

watch(
  () => settings.theme,
  (theme) => {
    requestMermaidTheme(theme);
    if (!host.value) return;
    captureDomPreservationState();
    cleanupScrollableTables(host.value);
    host.value.innerHTML = html.value;
    void runPostRender();
  },
);

function overlayStrings(): OverlayStrings {
  return {
    close: t('overlay.close'),
    zoomIn: t('overlay.zoomIn'),
    zoomOut: t('overlay.zoomOut'),
    resetZoom: t('overlay.resetZoom'),
    image: t('overlay.image'),
    diagram: t('overlay.diagram'),
  };
}

function attachImageOverlayHandlers() {
  if (!host.value) return;

  installSvgImageFallbacks(host.value);

  const images = host.value.querySelectorAll('img');
  for (const img of Array.from(images)) {
    if ((img as HTMLElement).dataset.overlayBound === '1') continue;
    (img as HTMLElement).dataset.overlayBound = '1';
    img.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
      openImageOverlay({
        source: img,
        title: img.alt || img.getAttribute('src') || undefined,
        strings: overlayStrings(),
      });
    });
  }

  const zoomBtnSvg =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="11" cy="11" r="7" />' +
    '<line x1="21" y1="21" x2="16.65" y2="16.65" />' +
    '<line x1="11" y1="8" x2="11" y2="14" />' +
    '<line x1="8" y1="11" x2="14" y2="11" />' +
    '</svg>';

  const createDiagramZoomBtn = (onOpen: () => void): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'diagram-zoom-btn';
    btn.title = t('overlay.zoomIn');
    btn.setAttribute('aria-label', t('overlay.zoomIn'));
    btn.innerHTML = zoomBtnSvg;
    btn.addEventListener('mousedown', (ev) => ev.stopPropagation());
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      onOpen();
    });
    return btn;
  };

  const blocks = host.value.querySelectorAll('.mermaid-block');
  for (const block of Array.from(blocks)) {
    if ((block as HTMLElement).dataset.overlayBound === '1') continue;
    (block as HTMLElement).dataset.overlayBound = '1';
    const openMermaidOverlay = () => {
      const svg = block.querySelector('svg');
      if (!svg) return;
      openImageOverlay({
        source: svg,
        strings: overlayStrings(),
        // #162 — Mermaid renders as inline SVG, so the WebView's own
        // "save image as" only offers HTML; give diagrams real PNG actions.
        actions: [
          { label: t('overlay.exportPng'), onClick: () => exportDiagramPng(svg) },
          { label: t('overlay.copyImage'), onClick: () => copyDiagramPng(svg) },
        ],
      });
    };
    block.addEventListener('click', ((e: MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
      openMermaidOverlay();
    }) as EventListener);
    if (!block.querySelector('.diagram-zoom-btn')) {
      block.appendChild(createDiagramZoomBtn(openMermaidOverlay));
    }
  }

  const plantumlBlocks = host.value.querySelectorAll('.plantuml-block');
  for (const block of Array.from(plantumlBlocks)) {
    if ((block as HTMLElement).dataset.zoomBound === '1') continue;
    (block as HTMLElement).dataset.zoomBound = '1';
    const img = block.querySelector('img');
    if (img && !block.querySelector('.diagram-zoom-btn')) {
      block.appendChild(
        createDiagramZoomBtn(() => {
          openImageOverlay({
            source: img,
            title: img.alt || img.getAttribute('src') || undefined,
            strings: overlayStrings(),
          });
        }),
      );
    }
  }
}

// #195 — fenced code blocks get a stable, one-click copy affordance. The
// implementation lives in lib/code-copy.ts so the live-edit editor and the
// Windows plain-block editor render the exact same button (v4.11.18).
function attachCodeCopyButtons() {
  if (!host.value) return;
  attachSharedCodeCopyButtons(host.value, {
    label: t('toolbar.copy'),
    onError: (err) => useToastsStore().error(t('toast.copyFailed', { error: String(err) })),
  });
}

// ── #162: single-diagram PNG export / copy ──────────────────────────

function diagramExportName(): string {
  const base = props.filePath?.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '');
  return base ? `${base}-diagram.png` : 'diagram.png';
}

async function exportDiagramPng(svg: SVGElement) {
  const toasts = useToastsStore();
  try {
    const blob = await svgToPngBlob(svg, { scale: 2, background: diagramBackground() });
    const path = await pickSavePath({
      defaultPath: diagramExportName(),
      filters: [{ name: 'PNG Image', extensions: ['png'] }],
    });
    if (!path) return;
    const buffer = new Uint8Array(await blob.arrayBuffer());
    await writeBinaryFile(path, Array.from(buffer));
    toasts.success(t('toast.savedName', { name: path.split(/[\\/]/).pop() ?? path }));
  } catch (err) {
    toasts.error(t('toast.exportFailedReason', { error: String(err) }));
  }
}

async function copyDiagramPng(svg: SVGElement) {
  const toasts = useToastsStore();
  try {
    const blob = await svgToPngBlob(svg, { scale: 2, background: diagramBackground() });
    try {
      const item = new ClipboardItem({ 'image/png': blob });
      await navigator.clipboard.write([item]);
    } catch {
      // WKWebView denies navigator.clipboard outside a user gesture /
      // focused document — same fallback as useExport.copyAsImage.
      const { writeImage } = await import('@tauri-apps/plugin-clipboard-manager');
      const { Image } = await import('@tauri-apps/api/image');
      const img = await Image.fromBytes(new Uint8Array(await blob.arrayBuffer()));
      await writeImage(img);
    }
    toasts.success(t('overlay.copyImage') + ' ✓');
  } catch (err) {
    toasts.error(t('toast.copyFailed', { error: String(err) }));
  }
}

watch(html, () => {
  // A re-render (incl. our own math write-back) invalidates popup geometry.
  mathEdit.value = null;
  void runPostRender();
});

watch(
  () => [settings.plantumlEnabled, settings.plantumlServer],
  () => {
    if (!host.value) return;
    captureDomPreservationState();
    cleanupScrollableTables(host.value);
    host.value.innerHTML = html.value;
    void runPostRender();
  },
);

/**
 * C07 — clicking a rendered task checkbox flips the `[ ]`/`[x]` marker on its
 * source line. The checkbox carries `data-line` on its enclosing <li>
 * (1-indexed, attached by lib/markdown.ts); toggleTaskLine rewrites the line
 * and tabs.setContent writes it back — the same affordance the editor's
 * plain blocks have (Editor.vue togglePlainTask).
 */
function onPreviewTaskClick(e: MouseEvent) {
  if (!props.tabId) return;
  const target = e.target as HTMLElement;
  if (
    !(target instanceof HTMLInputElement) ||
    target.type !== 'checkbox' ||
    !target.classList.contains('task-list-item-checkbox')
  ) {
    return;
  }
  const li = target.closest('li[data-line]');
  const line = li ? Number(li.getAttribute('data-line') || 0) : 0;
  if (!line) return;
  // Undo the browser's pre-click checked flip; the re-render triggered by
  // setContent repaints the real state from source.
  e.preventDefault();
  // toggleTaskLine returns null when that line is no longer a task — never
  // write back then (same stale-line contract as the tasks panel).
  const next = toggleTaskLine(props.source || '', line);
  if (next === null) return;
  tabs.setContent(props.tabId, next);
  // Flush preview render immediately on nextTick so task checkbox toggles
  // feel instantaneous in both Reading mode and Split Preview.
  void nextTick(() => {
    if (isUnmounted) return;
    if (renderTimer) {
      clearTimeout(renderTimer);
      renderTimer = null;
    }
    renderPreviewNow(true);
  });
}

/**
 * Intercept all link clicks inside the preview pane and open them in the
 * system browser instead of navigating the Tauri webview (which would
 * replace the Catstep MD UI with the target page).
 */
function scrollToHeadingFragment(rawFragment: string): boolean {
  const article = host.value;
  if (!article) return false;
  const container = article.parentElement as HTMLElement | null;
  let decoded = rawFragment;
  try {
    decoded = decodeURIComponent(rawFragment);
  } catch {}
  const candidates = Array.from(article.querySelectorAll<HTMLElement>('[id]'));
  const norm = (s: string) => s.toLowerCase().trim();
  const target =
    candidates.find((el) => el.id === decoded || el.id === rawFragment) ??
    candidates.find((el) => norm(el.id) === norm(decoded)) ??
    candidates.find((el) => norm(el.textContent || '') === norm(decoded));
  if (!target) return false;
  if (container) {
    const top = Math.max(0, container.scrollTop + target.getBoundingClientRect().top - container.getBoundingClientRect().top - 24);
    container.scrollTo({ top, behavior: 'smooth' });
  } else {
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  return true;
}

function handleLinkClick(e: MouseEvent) {
  const anchor = (e.target as HTMLElement).closest('a');
  if (!anchor) return;
  // Wikilink (F1, v2.0): intercept and dispatch resolution to App.vue.
  if (anchor.classList.contains('md-wikilink')) {
    const target = anchor.getAttribute('data-wikilink-target') || '';
    const heading = anchor.getAttribute('data-wikilink-heading') || '';
    if (!target && heading) {
      e.preventDefault();
      e.stopPropagation();
      scrollToHeadingFragment(heading);
      return;
    }
    if (target) {
      e.preventDefault();
      e.stopPropagation();
      window.dispatchEvent(new CustomEvent('solomd:wiki-open', { detail: { target, heading: heading || undefined } }));
    }
    return;
  }
  const href = anchor.getAttribute('href');
  if (!href) return;
  // In-page anchor jumps (#heading) scoped to this preview pane
  if (href.startsWith('#')) {
    e.preventDefault();
    e.stopPropagation();
    scrollToHeadingFragment(href.slice(1));
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  // External URL: open in system browser
  if (/^(https?|mailto|tel):/i.test(href)) {
    openUrl(href).catch((err) => {
      console.warn('[Preview] openUrl failed:', href, err);
    });
    return;
  }
  if (props.filePath) {
    const resolved = resolveRelativePath(props.filePath, href);
    files.openLinkedFile(resolved, { bypassNewWindow: true }).catch((err) => {
      console.warn('[Preview] openLinkedFile failed:', resolved, err);
    });
  }
}

function resolveRelativePath(basePath: string, href: string): string {
  // Strip any #fragment / ?query the anchor may carry, then decode.
  let rel = href.replace(/[#?].*$/, '');
  try {
    rel = decodeURIComponent(rel);
  } catch {
    /* malformed encoding — fall back to the raw href */
  }
  if (/^[a-zA-Z]:[\\/]/.test(rel) || rel.startsWith('/')) {
    return rel;
  }
  const winStyle = basePath.includes('\\') && !basePath.includes('/');
  const sepCh = winStyle ? '\\' : '/';
  // #138 — a UNC path (`\\server\share\…`, or WSL's `\\wsl$\Ubuntu\…` /
  // `\\wsl.localhost\…`) starts with a DOUBLE separator. Splitting on
  // `[\\/]+` collapses that pair into one match, so a naive join emits a
  // single leading `\` — an invalid path that Rust's `fs::read` rejects with
  // os error 3. Detect it and restore the second leading separator.
  const isUnc = /^[\\/]{2}/.test(basePath);
  // Directory segments of the current file (drop the file name itself).
  const segs = basePath.split(/[\\/]+/);
  segs.pop();
  for (const part of rel.split(/[\\/]+/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segs.length > 1) segs.pop();
      continue;
    }
    segs.push(part);
  }
  const joined = segs.join(sepCh);
  return isUnc ? sepCh + joined : joined;
}

// ── In-place table floating toolbar ─────────────────────────────────────────
const previewTableState = ref<{
  visible: boolean;
  top: number;
  left: number;
  align: TableAlign;
  canDeleteRow: boolean;
  canDeleteCol: boolean;
  offset: number;
}>({
  visible: false,
  top: 0,
  left: 0,
  align: null,
  canDeleteRow: true,
  canDeleteCol: true,
  offset: 0,
});

function onPreviewTableClick(e: MouseEvent) {
  if (!props.tabId || !props.editableTables) return;
  const target = e.target as HTMLElement;
  const table = target.closest('table');
  if (!table) {
    if (!target.closest('.inplace-tbl-toolbar')) {
      previewTableState.value.visible = false;
    }
    return;
  }
  const sourceLineAttr = table.getAttribute('data-source-line');
  const sourceLine = sourceLineAttr ? Number(sourceLineAttr) : 0;
  if (!sourceLine) return;

  const lines = (props.source || '').split('\n');
  const span = findTableSpan(lines, sourceLine - 1) || findTableSpan(lines, sourceLine);
  if (!span) return;

  const rect = table.getBoundingClientRect();
  const rawTop = rect.top - 42 > 45 ? rect.top - 42 : rect.bottom + 8;
  const top = Math.max(46, Math.min(rawTop, window.innerHeight - 48));
  const left = Math.max(12, Math.min(rect.left + 10, window.innerWidth - 300));

  const cellEl = target.closest('th, td') as HTMLTableCellElement | null;
  const caretCol = cellEl ? cellEl.cellIndex : 0;
  const trEl = target.closest('tr');
  const isHeader = trEl?.parentElement?.tagName === 'THEAD' || cellEl?.tagName === 'TH';

  const starts: number[] = [];
  let off = 0;
  for (const line of lines) {
    starts.push(off);
    off += line.length + 1;
  }
  const from = starts[span.startLine];
  const to = starts[span.endLine] + lines[span.endLine].length;
  const model = parseTable((props.source || '').slice(from, to));
  if (!model) return;

  const targetRow = isHeader
    ? -1
    : Math.min(model.rows.length - 1, Math.max(0, trEl ? (trEl as HTMLTableRowElement).sectionRowIndex : 0));

  const offset = getCellDocOffset(props.source || '', span.startLine, targetRow, caretCol);

  previewTableState.value = {
    visible: true,
    top,
    left,
    align: model.aligns[caretCol] ?? null,
    canDeleteRow: !isHeader && model.rows.length > 0,
    canDeleteCol: model.header.length > 1,
    offset,
  };
}

function onPreviewTableAction(action: TableActionType) {
  if (!props.tabId) return;
  const res = performTableAction(props.source || '', previewTableState.value.offset, action);
  if (res) {
    tabs.setContent(props.tabId, res.text);
    previewTableState.value.visible = false;
  }
}

function onPreviewOpenFullTable() {
  if (!props.tabId) return;
  const sourceAtOpen = props.source || '';
  const info = findTableAtCursor(sourceAtOpen, previewTableState.value.offset);
  if (!info) return;
  previewTableState.value.visible = false;
  openTableEditor({
    source: info.source,
    apply: (markdown: string) => {
      const current = props.source || '';
      if (current.slice(info.from, info.to) === info.source) {
        tabs.setContent(props.tabId!, current.slice(0, info.from) + markdown + current.slice(info.to));
      } else {
        const refreshed = findTableAtCursor(current, Math.min(previewTableState.value.offset, current.length));
        if (refreshed) {
          tabs.setContent(props.tabId!, current.slice(0, refreshed.from) + markdown + current.slice(refreshed.to));
        }
      }
    },
  });
}

watch(() => props.tabId, () => {
  previewTableState.value.visible = false;
  if (mathEdit.value) cancelMathEdit();
  searchOpen.value = false;
});

let scrollEmitRaf: number | null = null;
function onPreviewScroll() {
  if (previewTableState.value.visible) {
    previewTableState.value.visible = false;
  }
  if (mathEdit.value) {
    mathEdit.value = null;
  }
  if (scrollEmitRaf == null) {
    scrollEmitRaf = requestAnimationFrame(() => {
      scrollEmitRaf = null;
      const article = host.value;
      const container = article?.parentElement as HTMLElement | null;
      if (!article || !container) return;
      const wrapTop = container.getBoundingClientRect().top + 12;
      const nodes = article.querySelectorAll<HTMLElement>('[data-source-line]');
      for (const el of Array.from(nodes)) {
        if (el.closest('section.footnotes')) continue;
        if ((el.tagName === 'UL' || el.tagName === 'OL' || el.tagName === 'BLOCKQUOTE') && el.querySelector('[data-source-line]')) continue;
        if (el.getBoundingClientRect().bottom >= wrapTop) {
          const line = Number(el.getAttribute('data-source-line') || 1);
          if (line > 0) emit('scroll-line', line);
          break;
        }
      }
    });
  }
}

onMounted(() => {
  isUnmounted = false;
  void runPostRender();
  host.value?.addEventListener('click', handleLinkClick);
  host.value?.addEventListener('click', onPreviewTaskClick);
  host.value?.addEventListener('click', onPreviewTableClick);
  host.value?.addEventListener('dblclick', onPreviewDblClick);
  host.value?.parentElement?.addEventListener('scroll', onPreviewScroll, { passive: true });
  host.value?.addEventListener('scroll', onPreviewScroll, { passive: true, capture: true });
});

onBeforeUnmount(() => {
  isUnmounted = true;
  renderGeneration++;
  if (scrollEmitRaf != null) {
    cancelAnimationFrame(scrollEmitRaf);
    scrollEmitRaf = null;
  }
  if (host.value) cleanupScrollableTables(host.value);
  host.value?.removeEventListener('click', handleLinkClick);
  host.value?.removeEventListener('click', onPreviewTaskClick);
  host.value?.removeEventListener('click', onPreviewTableClick);
  host.value?.removeEventListener('dblclick', onPreviewDblClick);
  host.value?.parentElement?.removeEventListener('scroll', onPreviewScroll);
  host.value?.removeEventListener('scroll', onPreviewScroll, true);
  previewTableState.value.visible = false;
  if (renderTimer) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }
  clearLinePulse();
});

function openSearch() {
  searchOpen.value = true;
  nextTick(() => searchRef.value?.focusInput());
}

let activePulseEl: HTMLElement | null = null;
let pulseTimer: ReturnType<typeof setTimeout> | null = null;

function clearLinePulse() {
  if (pulseTimer) {
    clearTimeout(pulseTimer);
    pulseTimer = null;
  }
  if (activePulseEl) {
    activePulseEl.classList.remove('preview-line-pulse');
    activePulseEl = null;
  }
}

function triggerLinePulse(target: HTMLElement) {
  clearLinePulse();
  activePulseEl = target;
  // Force reflow when re-pulsing the same element so animation restarts cleanly.
  void target.offsetWidth;
  target.classList.add('preview-line-pulse');
  pulseTimer = setTimeout(() => {
    if (activePulseEl) {
      activePulseEl.classList.remove('preview-line-pulse');
      activePulseEl = null;
    }
    pulseTimer = null;
  }, 900);
}

function scrollToLine(line: number, smooth = true, pulse = true) {
  const article = host.value;
  if (!article) return;
  const container = article.parentElement as HTMLElement | null;
  if (!container) return;

  const nodes = Array.from(
    article.querySelectorAll<HTMLElement>('[data-source-line]'),
  )
    .filter((el) => !el.closest('section.footnotes'))
    .sort((a, b) => Number(a.getAttribute('data-source-line') || 0) - Number(b.getAttribute('data-source-line') || 0));
  if (nodes.length === 0) return;

  let lo = 0;
  let hi = nodes.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const n = Number(nodes[mid].getAttribute('data-source-line') || 0);
    if (n <= line) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const target = nodes[best];
  const targetTop = target.getBoundingClientRect().top;
  const containerTop = container.getBoundingClientRect().top;
  const offset = Math.max(0, container.scrollTop + (targetTop - containerTop) - 32);
  container.scrollTo({ top: offset, behavior: smooth ? 'smooth' : 'auto' });
  if (pulse) {
    triggerLinePulse(target);
  }
}

// #189 — copying rendered content into mail clients / rich editors dropped
// the table borders: the copied HTML referenced our stylesheet classes,
// which don't travel with the clipboard. When the selection contains a
// table, rewrite the text/html clipboard flavor with the essential styles
// inlined (neutral light palette — the paste target is typically a white
// document regardless of the app theme).
function onPreviewCopy(e: ClipboardEvent) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !e.clipboardData) return;
  const range = sel.getRangeAt(0);
  const frag = range.cloneContents();
  if (!frag.querySelector('table')) return;
  const wrap = document.createElement('div');
  wrap.appendChild(frag);
  for (const table of Array.from(wrap.querySelectorAll('table'))) {
    table.setAttribute(
      'style',
      'border-collapse:collapse;border-spacing:0;' + (table.getAttribute('style') || ''),
    );
    for (const cell of Array.from(table.querySelectorAll('th,td'))) {
      const isHeader = cell.tagName === 'TH';
      cell.setAttribute(
        'style',
        `border:1px solid #c9c9c9;padding:6px 12px;${isHeader ? 'background:#f2f2f2;font-weight:600;' : ''}` +
          (cell.getAttribute('style') || ''),
      );
    }
  }
  e.clipboardData.setData('text/html', wrap.innerHTML);
  e.clipboardData.setData('text/plain', sel.toString());
  e.preventDefault();
}

defineExpose({ scrollToLine, openSearch });
</script>

<template>
  <div class="preview-host" :class="{ 'preview-host--reading': skin === 'reading' }" @copy="onPreviewCopy">
    <PreviewSearch
      v-if="searchOpen && host"
      ref="searchRef"
      :container="host"
      @close="searchOpen = false"
    />
    <article
      ref="host"
      id="write"
      class="preview-content"
      :class="{
        'preview-content--fit': settings.previewFitWidth,
        'preview-content--reading': skin === 'reading',
        'cb-numbered-on': settings.codeBlockLineNumbers,
        'cb-wrap-on': settings.codeBlockWrap,
      }"
      :style="{ '--preview-max-width': `${settings.previewMaxWidth || 760}px` }"
      v-html="html"
    ></article>

    <!-- v4.6 — editable display math: inline LaTeX editor opened by
         double-clicking a rendered $$…$$ formula. -->
    <template v-if="mathEdit">
      <div class="math-edit-backdrop" @mousedown="cancelMathEdit"></div>
      <div
        class="math-edit-popover"
        :style="{ top: `${mathEdit.top}px`, left: `${mathEdit.left}px`, width: `${mathEdit.width}px` }"
        @mousedown.stop
      >
        <div class="math-edit-head"><span>LaTeX</span></div>
        <textarea
          ref="mathTextarea"
          v-model="mathDraft"
          class="math-edit-area"
          spellcheck="false"
          rows="3"
          @keydown="onMathKeydown"
        ></textarea>
        <div class="math-edit-actions">
          <button class="math-edit-btn" @mousedown.prevent="cancelMathEdit">{{ t('unsaved.cancel') }}</button>
          <button class="math-edit-btn math-edit-btn--primary" @mousedown.prevent="saveMathEdit">{{ t('unsaved.save') }} <span class="math-edit-kbd">⌘↵</span></button>
        </div>
      </div>
    </template>

    <InPlaceTableToolbar
      v-if="previewTableState.visible"
      :top="previewTableState.top"
      :left="previewTableState.left"
      :align="previewTableState.align"
      :can-delete-row="previewTableState.canDeleteRow"
      :can-delete-col="previewTableState.canDeleteCol"
      @action="onPreviewTableAction"
      @open-full="onPreviewOpenFullTable"
      @close="previewTableState.visible = false"
    />
  </div>
</template>

<!--
  Intentionally NOT scoped: the markdown HTML is injected via v-html, so
  Vue's scoped-style attribute wouldn't make it onto those child nodes
  anyway. Manually prefixing every rule with `.preview-content` keeps
  styles contained to the preview pane while still letting user-provided
  custom CSS (injected via custom-theme.ts at the end of <head>) override
  on equal-or-higher specificity.
-->
<style>
.preview-host {
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--bg);
  border-left: 1px solid var(--border);
}
:where(.preview-content) {
  /* v4.10 #165 — column width is user-tunable (previewMaxWidth setting sets
     the var on the article); 760px was the old hardcoded value. */
  max-width: var(--preview-max-width, 760px);
  margin: 0 auto;
  padding: 28px 36px 64px;
  color: var(--text);
  /* #133 — honor the editor `fontFamily` setting (set as `--content-font-family`
     in App.vue) so the rendered pane matches the editor in split view. Falls
     back to the UI font when unset. */
  font-family: var(--content-font-family, var(--font-ui));
  /* v4.3.0 PR #74 — preview-only font size; driven by settings.previewFontSize
     via the `--content-font-size` CSS custom property set in App.vue. */
  font-size: var(--content-font-size, 15px);
  line-height: var(--content-line-height, 1.75);
}
.preview-content--fit#write,
.preview-content--fit {
  max-width: none !important;
  padding: 28px 16px 64px;
}
:where(.preview-content) h1,
:where(.preview-content) h2,
:where(.preview-content) h3,
:where(.preview-content) h4,
:where(.preview-content) h5,
:where(.preview-content) h6 {
  font-family: var(--heading-font-family, inherit);
  font-weight: 700;
  line-height: 1.25;
  margin: 1.6em 0 0.5em;
}
:where(.preview-content) h1 {
  font-size: 2em;
  border-bottom: 1px solid var(--border);
  padding-bottom: 0.3em;
}
:where(.preview-content) h2 {
  font-size: 1.5em;
  border-bottom: 1px solid var(--border);
  padding-bottom: 0.25em;
}
:where(.preview-content) h3 { font-size: 1.2em; }
:where(.preview-content) p { margin: var(--content-p-margin, 0.8em) 0; }
:where(.preview-content) a {
  color: var(--accent);
  text-decoration: none;
}
:where(.preview-content) a:hover { text-decoration: underline; }
:where(.preview-content) code:not(pre code) {
  display: inline-block;
  vertical-align: baseline;
  max-width: 100%;
  box-sizing: border-box;
  word-break: break-word;
  overflow-wrap: break-word;
  line-height: 1.4;
  font-family: var(--font-mono);
  font-size: 0.9em;
  background: var(--bg-hover);
  padding: 0.15em 0.4em;
  border-radius: 4px;
}
:where(.preview-content) kbd {
  display: inline-block;
  padding: 0.15em 0.45em;
  font-family: var(--font-mono);
  font-size: 0.82em;
  line-height: 1.2;
  color: var(--text);
  background-color: var(--bg-hover, #f3f4f6);
  border: 1px solid var(--border, #d1d5db);
  border-radius: 4px;
  box-shadow: 0 1px 0 1px rgba(0, 0, 0, 0.08), inset 0 -1px 0 rgba(0, 0, 0, 0.15);
  vertical-align: middle;
  white-space: nowrap;
}
:where(.preview-content) pre {
  font-family: var(--font-mono);
  background: var(--bg-hover);
  padding: 14px 16px;
  border-radius: 6px;
  overflow-x: auto;
}
/* #195 / v4.11.18 — the copy-button chrome now lives in styles/main.css so
 * the preview pane, the Windows plain-block live editor and the CodeMirror
 * live-edit mode all render the identical affordance. */
:where(.preview-content) pre code {
  font-family: var(--font-mono);
  background: transparent;
  padding: 0;
}
/* #178: opt-in soft wrap for long code lines (no horizontal scrollbar).
 * break-word keeps normal tokens intact and only splits ones wider than
 * the block (long URLs, hashes). */
.preview-content.cb-wrap-on pre {
  white-space: pre-wrap;
  overflow-wrap: break-word;
  word-break: break-word;
  overflow-x: visible;
}
/* v4.3.0 issue #65: optional line numbers for fenced code blocks. The
 * `.cb-line` wrappers are always emitted by markdown.ts; numbering is
 * activated only when `.preview-content` has `cb-numbered-on`, set by the
 * `codeBlockLineNumbers` setting. Counter increments per line; the gutter
 * uses ::before so it doesn't pollute copy/paste of the code itself. */
.preview-content.cb-numbered-on pre.cb-numbered {
  counter-reset: cb-line;
  padding-left: 0;
}
.preview-content.cb-numbered-on pre.cb-numbered code {
  display: block;
  /* #164 — the markup keeps a literal '\n' between the block-level .cb-line
   * spans (needed for the inline, non-numbered flow). Under `pre` whitespace
   * each of those newlines renders an EMPTY line box, doubling the apparent
   * line spacing. Collapse them here; each .cb-line restores `pre` for its
   * own content so indentation survives. */
  white-space: normal;
}
.preview-content.cb-numbered-on pre.cb-numbered code .cb-line {
  counter-increment: cb-line;
  display: block;
  padding-left: 3.4em;
  position: relative;
  white-space: pre;
}
/* #211 — code-block-wrap wins over line numbers: long numbered lines soft-wrap
 * (hanging under the gutter) instead of overflowing. Without this, `.cb-line`'s
 * `white-space: pre` above shadows `.cb-wrap-on pre` whenever both toggles are
 * on. Same override mirrored in Editor.vue for the live-edit blocks. */
.preview-content.cb-wrap-on.cb-numbered-on pre.cb-numbered code .cb-line {
  white-space: pre-wrap;
  overflow-wrap: break-word;
  word-break: break-word;
}
.preview-content.cb-numbered-on pre.cb-numbered code .cb-line::before {
  content: counter(cb-line);
  position: absolute;
  left: 0;
  width: 2.6em;
  padding-right: 0.6em;
  text-align: right;
  color: var(--text-faint);
  border-right: 1px solid var(--border);
  user-select: none;
  -webkit-user-select: none;
}
:where(.preview-content) blockquote {
  border-left: 3px solid var(--md-quote, var(--accent));
  margin: 1em 0;
  padding: 0.2em 1em;
  color: var(--md-quote-text, var(--text-muted));
}
:where(.preview-content) ul,
:where(.preview-content) ol {
  padding-left: 1.6em;
}
:where(.preview-content) table {
  border-collapse: collapse;
  margin: 1em 0;
}
:where(.preview-content--fit) table {
  width: 100%;
}
:where(.preview-content) th,
:where(.preview-content) td {
  border: 1px solid var(--border);
  padding: 6px 12px;
}
:where(.preview-content) hr {
  border: none;
  border-top: 1px solid var(--md-hr, var(--border));
  margin: 2em 0;
}
:where(.preview-content) img {
  max-width: 100%;
  border-radius: 4px;
  cursor: zoom-in;
  transition: opacity 0.15s;
}
:where(.preview-content) img:hover {
  opacity: 0.85;
}
:where(.preview-content) .mermaid-block {
  position: relative;
  display: flex;
  justify-content: center;
  margin: 1.5em 0;
  cursor: zoom-in;
  transition: opacity 0.15s;
}
/* v4.10 #163 — PlantUML server-rendered diagrams. */
:where(.preview-content) .plantuml-block {
  position: relative;
  display: flex;
  justify-content: center;
  margin: 1.5em 0;
}
.preview-content .diagram-zoom-btn {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 8px;
  border: 1px solid var(--glass-border, var(--border));
  background: var(--glass-popover, color-mix(in srgb, var(--bg-elev, var(--bg)) 84%, transparent));
  backdrop-filter: blur(12px) saturate(160%);
  -webkit-backdrop-filter: blur(12px) saturate(160%);
  color: var(--text-muted);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
  cursor: pointer;
  opacity: 0.45;
  transition: opacity 0.16s ease, color 0.16s ease, background 0.16s ease, border-color 0.16s ease, transform 0.14s var(--ease-spring, ease);
}
.preview-content .mermaid-block:hover .diagram-zoom-btn,
.preview-content .plantuml-block:hover .diagram-zoom-btn,
.preview-content .diagram-zoom-btn:hover,
.preview-content .diagram-zoom-btn:focus-visible {
  opacity: 1;
  color: var(--accent);
  border-color: var(--accent-ring);
  background: var(--accent-soft, var(--bg-elev));
  outline: none;
}
.preview-content .diagram-zoom-btn:active {
  transform: scale(0.92);
}
:where(.preview-content) .plantuml-block img {
  max-width: 100%;
  height: auto;
}
:where(.preview-content) .plantuml-error {
  color: var(--text-muted);
  border-left: 3px solid var(--accent);
  white-space: pre-wrap;
}
:where(.preview-content) .mermaid-block:hover {
  opacity: 0.85;
}
:where(.preview-content) .mermaid-block svg {
  max-width: 100%;
  height: auto;
}
:where(.preview-content) .mermaid-error {
  color: var(--danger);
  background: rgba(214, 69, 69, 0.08);
  border-left: 3px solid var(--danger);
}
/* F7 — static whiteboard thumbnail in preview/reading/export. */
:where(.preview-content) .whiteboard-block {
  display: flex;
  justify-content: center;
  margin: 1.5em 0;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
}
:where(.preview-content) .whiteboard-block svg {
  max-width: 100%;
  height: auto;
}
:where(.preview-content) .whiteboard-block--clickable {
  cursor: pointer;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
:where(.preview-content) .whiteboard-block--clickable:hover {
  border-color: var(--accent, #ff9f40);
  box-shadow: 0 0 0 1px var(--accent, #ff9f40);
}
:where(.preview-content) .whiteboard-block--clickable:focus-visible {
  outline: 2px solid var(--accent, #ff9f40);
  outline-offset: 2px;
}
:where(.preview-content) .whiteboard-block--empty {
  color: var(--text-faint);
  font-style: italic;
}
:where(.preview-content) .katex-display {
  overflow-x: auto;
  overflow-y: hidden;
  margin: 1em 0;
}
/* Wikilinks (F1, v2.0) */
.preview-content .md-wikilink {
  color: var(--accent, #ff9f40);
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, transparent);
  padding: 1px 5px;
  border-radius: 4px;
  text-decoration: none;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.12s;
}
.preview-content .md-wikilink::before {
  content: '🔗';
  font-size: 0.75em;
  margin-right: 3px;
  opacity: 0.6;
}
.preview-content .md-wikilink:hover {
  background: color-mix(in srgb, var(--accent, #ff9f40) 22%, transparent);
  text-decoration: underline;
}
/* Preview search highlights */
.preview-content .ps-mark {
  background: rgba(255, 159, 64, 0.3);
  color: inherit;
  padding: 1px 0;
  border-radius: 2px;
}
.preview-content .ps-mark--current {
  background: var(--accent);
  color: var(--accent-fg, #fff);
}

/* ----- v2.4 Reading mode skin -----
 *
 * "Public reading mode" — full-bleed, single-doc preview without any
 * editor chrome. We override a handful of `.preview-content` rules
 * (max-width up, padding up, serif body, looser line-height) and lean
 * on `--font-reading` so the user can override via the existing custom-
 * font setting if they prefer a different serif.
 *
 * macOS ships Charter and Iowan Old Style; Windows has Cambria; Linux
 * usually has DejaVu Serif via fontconfig. The whole stack collapses to
 * a generic `serif` if none of those exist.
 */
.preview-host--reading {
  /* Ditch the editor-pane border — reading mode is full-bleed. */
  border-left: 0;
  background: var(--bg);
}
.preview-content--reading {
  /* Gitee IK9BBG — a face the user chose wins over the built-in serif stack.
     It has to be var()'s fallback argument, not a comma-separated sibling:
     an undefined `var(--x)` makes the whole declaration invalid, which would
     drop reading mode's serif for everyone who hasn't set a font. */
  --font-reading: var(
    --content-font-user,
    Charter,
    "Iowan Old Style",
    "Source Serif Pro",
    "Source Serif",
    "PT Serif",
    Cambria,
    "Liberation Serif",
    "Noto Serif",
    Georgia,
    serif
  );
  /* v4.10 #165 — reading column follows the same width setting as the
     preview pane (720px was the old hardcoded serif column). */
  max-width: var(--preview-max-width, 720px);
  margin: 0 auto;
  padding: 64px 32px 96px;
  font-family: var(--font-reading);
  /* #143 — scale with the user's preview font size instead of a fixed 18px
     (the setting looked dead in reading mode). 1.2× keeps reading mode's
     slightly-larger-than-preview feel at the 15px default (= the old 18px). */
  font-size: calc(var(--content-font-size, 15px) * 1.2);
  line-height: 1.8;
  color: var(--text);
}
/* #117 — let the Fit-Width toggle widen reading mode too (full-bleed reading
   column instead of the fixed 720px). Needs higher specificity than the plain
   `.preview-content--reading` rule above, which appears later in source. */
.preview-content--reading.preview-content--fit {
  max-width: none;
}
:where(.preview-content--reading) h1,
:where(.preview-content--reading) h2,
:where(.preview-content--reading) h3,
:where(.preview-content--reading) h4 {
  font-family: var(--font-reading);
  letter-spacing: -0.005em;
}
:where(.preview-content--reading) h1 {
  font-size: 2.2em;
  margin-top: 0;
  border-bottom: 0;
  padding-bottom: 0;
}
:where(.preview-content--reading) h2 {
  font-size: 1.55em;
  border-bottom: 0;
  padding-bottom: 0;
  margin: 2em 0 0.5em;
}
:where(.preview-content--reading) p {
  margin: 1em 0;
}
:where(.preview-content--reading) blockquote {
  border-left: 3px solid var(--border);
  color: var(--text-muted);
  font-style: italic;
}
/* Tighten max-width on phones; on iPad keep the comfy reading column. */
@media (max-width: 540px) {
  .preview-content--reading {
    padding: 32px 18px 64px;
    font-size: calc(var(--content-font-size, 15px) * 1.13);
  }
}

/* ── Line-jump gentle pulse highlight (outline / edit↔reading sync) ─────── */
@keyframes previewLinePulse {
  0% {
    background-color: color-mix(in srgb, var(--accent) 20%, transparent);
    box-shadow: -3px 0 0 0 var(--accent), 0 0 0 4px color-mix(in srgb, var(--accent) 12%, transparent);
  }
  30% {
    background-color: color-mix(in srgb, var(--accent) 14%, transparent);
    box-shadow: -3px 0 0 0 var(--accent), 0 0 0 3px color-mix(in srgb, var(--accent) 8%, transparent);
  }
  100% {
    background-color: transparent;
    box-shadow: 0 0 0 0 transparent;
  }
}
.preview-content .preview-line-pulse {
  border-radius: 6px;
  animation: previewLinePulse 0.9s cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

/* ── Interactive task checkboxes & touch affordances ──────────────────── */
.preview-content .task-list-item-checkbox:not(:disabled) {
  cursor: pointer;
  touch-action: manipulation;
  width: 15px;
  height: 15px;
  vertical-align: middle;
  transform: translateY(-1px);
  transition: transform 0.12s ease;
}
.preview-content .task-list-item-checkbox:not(:disabled):active {
  transform: translateY(-1px) scale(0.92);
}

/* Always-visible translucent glass code-copy & diagram zoom controls on touch / narrow viewports */
@media (hover: none), (pointer: coarse) {
  .preview-content .code-copy-button,
  .preview-content .code-copy-btn {
    opacity: 0.94 !important;
    min-height: 26px;
    padding: 0 10px;
    background: var(--glass-popover, color-mix(in srgb, var(--bg-elev, var(--bg)) 86%, transparent));
    backdrop-filter: blur(12px) saturate(160%);
    -webkit-backdrop-filter: blur(12px) saturate(160%);
    border-color: var(--glass-border, var(--border));
    color: var(--text);
    box-shadow: 0 1px 6px rgba(0, 0, 0, 0.08);
    touch-action: manipulation;
  }
  .preview-content .code-copy-button:active,
  .preview-content .code-copy-btn:active {
    transform: scale(0.92);
    color: var(--accent);
    background: var(--accent-soft);
    border-color: var(--accent-ring);
  }
  .preview-content .diagram-zoom-btn {
    opacity: 0.94;
    width: 32px;
    height: 32px;
    color: var(--text);
    touch-action: manipulation;
  }
  .preview-content .task-list-item-checkbox:not(:disabled) {
    width: 19px;
    height: 19px;
    min-width: 19px;
    min-height: 19px;
    margin-right: 0.6rem;
    transform: translateY(-1px);
  }
}

:root.narrow-viewport .preview-content .code-copy-button,
:root.narrow-viewport .preview-content .code-copy-btn {
  opacity: 0.94 !important;
  min-height: 26px;
  padding: 0 10px;
  background: var(--glass-popover, color-mix(in srgb, var(--bg-elev, var(--bg)) 86%, transparent));
  backdrop-filter: blur(12px) saturate(160%);
  -webkit-backdrop-filter: blur(12px) saturate(160%);
  border-color: var(--glass-border, var(--border));
  color: var(--text);
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.08);
  touch-action: manipulation;
}
:root.narrow-viewport .preview-content .code-copy-button:active,
:root.narrow-viewport .preview-content .code-copy-btn:active {
  transform: scale(0.92);
  color: var(--accent);
  background: var(--accent-soft);
  border-color: var(--accent-ring);
}
:root.narrow-viewport .preview-content .diagram-zoom-btn {
  opacity: 0.94;
  width: 32px;
  height: 32px;
  color: var(--text);
  touch-action: manipulation;
}
:root.narrow-viewport .preview-content .task-list-item-checkbox:not(:disabled) {
  width: 19px;
  height: 19px;
  min-width: 19px;
  min-height: 19px;
  margin-right: 0.6rem;
  transform: translateY(-1px);
}

/* ── Editable display math (v4.6) ───────────────────────────────────── */
/* The formula container lives inside v-html, so scope it to .preview-content. */
:where(.preview-content) .md-math-block {
  cursor: pointer;
  border-radius: 6px;
  transition: background 0.12s ease;
}
:where(.preview-content) .md-math-block:hover {
  background: color-mix(in srgb, var(--accent, #ff9f40) 12%, transparent);
}
/* Popover + backdrop are Preview's own nodes (not v-html). */
.math-edit-backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
}
.math-edit-popover {
  position: fixed;
  z-index: 41;
  max-width: 90vw;
  background: var(--bg, #fff);
  border: 1px solid var(--border, #ddd);
  border-radius: 10px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.18);
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.math-edit-head {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-muted, #888);
  padding: 0 2px;
}
.math-edit-area {
  width: 100%;
  box-sizing: border-box;
  min-height: 64px;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text, #222);
  background: var(--bg-elevated, var(--bg, #fff));
  border: 1px solid var(--border, #ddd);
  border-radius: 6px;
  padding: 8px;
  outline: none;
}
.math-edit-area:focus {
  border-color: var(--accent, #ff9f40);
}
.math-edit-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.math-edit-btn {
  font-size: 13px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--border, #ddd);
  background: transparent;
  color: var(--text, #222);
  cursor: pointer;
}
.math-edit-btn:hover {
  background: color-mix(in srgb, var(--text, #000) 6%, transparent);
}
.math-edit-btn--primary {
  background: var(--accent, #ff9f40);
  border-color: var(--accent, #ff9f40);
  color: #000;
}
.math-edit-btn--primary:hover {
  filter: brightness(0.96);
}
.math-edit-kbd {
  opacity: 0.6;
  font-size: 11px;
  margin-left: 2px;
}
</style>
