<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import yaml from 'js-yaml';
import { renderMarkdown, extractImageRoot } from '../lib/markdown';
import { rewriteImageUrls, resolveImageSrc } from '../lib/image-resolve';
import { getMermaid } from '../lib/mermaid-lazy';
import { useI18n } from '../i18n';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { toggleFullscreen } from '../lib/fullscreen';
import Reveal from 'reveal.js';
import 'reveal.js/reveal.css';

const STORAGE_KEY = 'solomd:slideshow:content';
const TITLE_KEY = 'solomd:slideshow:title';
const FILE_PATH_KEY = 'solomd:slideshow:filePath';

const { t } = useI18n();

const containerRef = ref<HTMLDivElement | null>(null);
const slidesRef = ref<HTMLDivElement | null>(null);
const total = ref(1);
const idx = ref(0);
const showHelp = ref(false);
const title = ref('');
const isOverview = ref(false);

// ── Presenter Timer ──────────────────────────────────────────────────────────
const elapsedSeconds = ref(0);
const timerRunning = ref(false);
let timerInterval: ReturnType<typeof setInterval> | null = null;

const formattedTimer = computed(() => {
  const s = elapsedSeconds.value;
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
});

function toggleTimer() {
  if (timerRunning.value) {
    pauseTimer();
  } else {
    startTimer();
  }
}

function startTimer() {
  if (timerRunning.value) return;
  timerRunning.value = true;
  timerInterval = setInterval(() => {
    elapsedSeconds.value += 1;
  }, 1000);
}

function pauseTimer() {
  timerRunning.value = false;
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function resetTimer() {
  pauseTimer();
  elapsedSeconds.value = 0;
}

// ── Laser Pointer Overlay (Shortcut: L) ──────────────────────────────────────
const laserActive = ref(false);
const laserVisible = ref(false);
const laserX = ref(-100);
const laserY = ref(-100);
let targetLaserX = -100;
let targetLaserY = -100;
let laserRafId: number | null = null;

function stepLaser() {
  if (!laserActive.value) {
    laserRafId = null;
    return;
  }
  const dx = targetLaserX - laserX.value;
  const dy = targetLaserY - laserY.value;
  if (Math.abs(dx) > 0.35 || Math.abs(dy) > 0.35) {
    laserX.value += dx * 0.38;
    laserY.value += dy * 0.38;
  } else {
    laserX.value = targetLaserX;
    laserY.value = targetLaserY;
  }
  laserRafId = requestAnimationFrame(stepLaser);
}

function toggleLaser() {
  laserActive.value = !laserActive.value;
  if (laserActive.value) {
    if (targetLaserX >= 0 && targetLaserY >= 0) {
      laserX.value = targetLaserX;
      laserY.value = targetLaserY;
      laserVisible.value = true;
    }
    if (laserRafId === null) {
      laserRafId = requestAnimationFrame(stepLaser);
    }
  } else {
    laserVisible.value = false;
    if (laserRafId !== null) {
      cancelAnimationFrame(laserRafId);
      laserRafId = null;
    }
  }
}

// ── Auto-Dim Presenter HUD ───────────────────────────────────────────────────
const hudIdle = ref(false);
const hudHovered = ref(false);
let hudIdleTimer: ReturnType<typeof setTimeout> | null = null;

function bumpHudActivity() {
  hudIdle.value = false;
  if (hudIdleTimer) clearTimeout(hudIdleTimer);
  hudIdleTimer = setTimeout(() => {
    if (!hudHovered.value && !showHelp.value) {
      hudIdle.value = true;
    }
  }, 3600);
}

function onHudEnter() {
  hudHovered.value = true;
  hudIdle.value = false;
  if (hudIdleTimer) clearTimeout(hudIdleTimer);
}

function onHudLeave() {
  hudHovered.value = false;
  bumpHudActivity();
}

function onPointerMove(e: PointerEvent) {
  targetLaserX = e.clientX;
  targetLaserY = e.clientY;
  if (laserActive.value) {
    if (!laserVisible.value) {
      laserX.value = e.clientX;
      laserY.value = e.clientY;
      laserVisible.value = true;
    }
  }
  bumpHudActivity();
}

function onTouchMove(e: TouchEvent) {
  const touch = e.touches[0];
  if (!touch) return;
  targetLaserX = touch.clientX;
  targetLaserY = touch.clientY;
  if (laserActive.value) {
    if (!laserVisible.value) {
      laserX.value = touch.clientX;
      laserY.value = touch.clientY;
      laserVisible.value = true;
    }
  }
  bumpHudActivity();
}

function onPointerLeaveWindow() {
  if (laserActive.value) {
    laserVisible.value = false;
  }
}

// ── Reveal Deck Controls ─────────────────────────────────────────────────────
type RevealDeck = InstanceType<typeof Reveal>;
let deck: RevealDeck | null = null;

function goPrev() {
  deck?.prev();
  bumpHudActivity();
}

function goNext() {
  deck?.next();
  bumpHudActivity();
}

function toggleOverview() {
  deck?.toggleOverview();
  bumpHudActivity();
}

interface SlideMeta {
  body: string;
  bg?: string;
  bgIsImage?: boolean;
  bgSize?: string;
  bgPosition?: string;
  bgOpacity?: string;
}

function extractMeta(raw: string): SlideMeta {
  const meta: SlideMeta = { body: raw };
  const lines = raw.split(/\r?\n/);
  const kept: string[] = [];
  let inHeader = true;
  for (const line of lines) {
    if (inHeader) {
      const m = /^\s*<!--\s*(bg|bg-size|bg-position|bg-opacity)\s*:\s*(.+?)\s*-->\s*$/.exec(line);
      if (m) {
        const key = m[1];
        const value = m[2];
        if (key === 'bg') {
          meta.bg = value;
          meta.bgIsImage = /^(https?:\/\/|\.{0,2}\/|file:|data:image\/)/.test(value)
            || /\.(jpe?g|png|gif|webp|avif|svg)\b/i.test(value);
        } else if (key === 'bg-size') {
          meta.bgSize = value;
        } else if (key === 'bg-position') {
          meta.bgPosition = value;
        } else if (key === 'bg-opacity') {
          meta.bgOpacity = value;
        }
        continue;
      }
      if (line.trim() === '') {
        kept.push(line);
        continue;
      }
      inHeader = false;
    }
    kept.push(line);
  }
  meta.body = kept.join('\n');
  return meta;
}

function isVerticalSeparator(line: string): boolean {
  return /^(?:[ ]{0,3}--[ ]*|<!--\s*vertical\s*-->)$/i.test(line);
}

function isHorizontalSeparator(line: string): boolean {
  if (isVerticalSeparator(line)) return false;
  return /^(?:[ ]{0,3}(?:(?:-[ ]*){3,}|(?:\*[ ]*){3,}|(?:_[ ]*){3,})\s*|<hr\s*\/?>|<!--\s*(?:slide|pagebreak)\s*-->|(?:——+|———+)\s*)$/i.test(line);
}

function splitSlides(src: string): string[][] {
  if (!src) return [['']];
  const lines = src.split(/\r?\n/);
  const decks: string[][] = [];
  let stack: string[] = [];
  let buf: string[] = [];
  let fence = '';

  function pushBuf() {
    stack.push(buf.join('\n'));
    buf = [];
  }
  function pushHorizontal() {
    pushBuf();
    decks.push(stack);
    stack = [];
  }

  for (const line of lines) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      const [, run, tail] = marker;
      if (!fence) fence = run;
      else if (run.startsWith(fence) && !tail.trim()) fence = '';
    }
    if (!fence && isHorizontalSeparator(line)) {
      pushHorizontal();
    } else if (!fence && isVerticalSeparator(line)) {
      pushBuf();
    } else {
      buf.push(line);
    }
  }
  pushHorizontal();

  if (decks.length > 1 && decks[0].every((s) => s.trim() === '')) {
    decks.shift();
  }
  return decks;
}

function buildSection(meta: SlideMeta, imageRoot: string | null, filePath?: string): HTMLElement {
  const section = document.createElement('section');
  if (meta.bg) {
    if (meta.bgIsImage) {
      const resolvedBg = /^(https?:|data:|blob:|asset:|tauri:)/i.test(meta.bg)
        ? meta.bg
        : resolveImageSrc(meta.bg, imageRoot, filePath);
      section.setAttribute('data-background-image', resolvedBg);
      if (meta.bgSize) section.setAttribute('data-background-size', meta.bgSize);
      if (meta.bgPosition) section.setAttribute('data-background-position', meta.bgPosition);
      if (meta.bgOpacity) section.setAttribute('data-background-opacity', meta.bgOpacity);
    } else {
      section.setAttribute('data-background', meta.bg);
      if (meta.bgOpacity) section.setAttribute('data-background-opacity', meta.bgOpacity);
    }
  }
  section.innerHTML = rewriteImageUrls(renderMarkdown(meta.body), imageRoot, filePath);
  return section;
}

function buildDeck(src: string, host: HTMLElement, imageRoot: string | null, filePath?: string) {
  while (host.firstChild) host.removeChild(host.firstChild);
  const decks = splitSlides(src);
  for (const stack of decks) {
    const horiz = stack.length > 1
      ? document.createElement('section')
      : null;
    if (horiz) host.appendChild(horiz);
    for (const slideSrc of stack) {
      const meta = extractMeta(slideSrc);
      const slide = buildSection(meta, imageRoot, filePath);
      (horiz || host).appendChild(slide);
    }
  }
}

async function renderSlideshowMermaid(host: HTMLElement) {
  const blocks = host.querySelectorAll('pre > code.language-mermaid');
  if (blocks.length === 0) return;
  try {
    const mermaid = await getMermaid();
    let seq = 0;
    for (const block of Array.from(blocks)) {
      const pre = block.parentElement as HTMLElement | null;
      if (!pre) continue;
      const code = (block.textContent || '').trim();
      try {
        const { svg } = await mermaid.render(`slide-mmd-${++seq}`, code);
        const wrap = document.createElement('div');
        wrap.className = 'mermaid-block';
        wrap.innerHTML = svg;
        pre.replaceWith(wrap);
      } catch (err) {
        const msg = document.createElement('pre');
        msg.textContent = `Mermaid error: ${(err as Error).message}`;
        pre.replaceWith(msg);
      }
    }
  } catch {}
}

async function exitShow() {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    try {
      const win = getCurrentWindow();
      if (await win.isFullscreen()) {
        await win.setFullscreen(false);
        await new Promise((r) => setTimeout(r, 350));
      }
      await win.close();
      return;
    } catch (e) {
      console.warn('slideshow exit failed', e);
    }
  }
  window.close();
}

function onKey(e: KeyboardEvent) {
  bumpHudActivity();

  if (e.key === 'ArrowDown' || e.key === 'j') {
    const curSlide = (deck as any)?.getCurrentSlide?.();
    if (curSlide && curSlide.scrollHeight - curSlide.scrollTop - curSlide.clientHeight > 15) {
      e.preventDefault();
      e.stopPropagation();
      curSlide.scrollBy({ top: 120, behavior: 'smooth' });
      return;
    }
  } else if (e.key === 'ArrowUp' || e.key === 'k') {
    const curSlide = (deck as any)?.getCurrentSlide?.();
    if (curSlide && curSlide.scrollTop > 15) {
      e.preventDefault();
      e.stopPropagation();
      curSlide.scrollBy({ top: -120, behavior: 'smooth' });
      return;
    }
  }

  if (e.key === 'l' || e.key === 'L') {
    e.preventDefault();
    toggleLaser();
  } else if (e.key === 'o' || e.key === 'O') {
    e.preventDefault();
    toggleOverview();
  } else if (e.key === 'f' || e.key === 'F') {
    e.preventDefault();
    toggleFullscreen();
  } else if (e.key === '?') {
    e.preventDefault();
    showHelp.value = !showHelp.value;
  } else if (e.key === 'Escape') {
    if (showHelp.value) {
      e.preventDefault();
      showHelp.value = false;
      return;
    }
    if (isOverview.value) {
      e.preventDefault();
      deck?.toggleOverview(false);
      return;
    }
    e.preventDefault();
    exitShow();
  }
}

onMounted(async () => {
  let source = '';
  let filePath = '';
  try {
    source = localStorage.getItem(STORAGE_KEY) || '';
    title.value = localStorage.getItem(TITLE_KEY) || 'Slideshow';
    filePath = localStorage.getItem(FILE_PATH_KEY) || '';
  } catch {}
  const imageRoot = extractImageRoot(source);
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  if (fmMatch) {
    try {
      const parsed = yaml.load(fmMatch[1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        source = source.slice(fmMatch[0].length);
      }
    } catch {}
  }
  document.title = `${title.value} — ${t('cmd.view.slideshow')}`;

  if (slidesRef.value) {
    buildDeck(source, slidesRef.value, imageRoot, filePath || undefined);
    await renderSlideshowMermaid(slidesRef.value);
  }

  if (containerRef.value) {
    deck = new Reveal(containerRef.value, {
      embedded: false,
      hash: false,
      controls: false,
      progress: true,
      slideNumber: false,
      keyboard: true,
      transition: 'slide',
      backgroundTransition: 'fade',
      autoSlide: 0,
      width: 1200,
      height: 720,
      margin: 0.04,
      minScale: 0.2,
      maxScale: 2.0,
      center: false,
      plugins: [],
    });
    await deck.initialize();
    deck.on('slidechanged', (event: any) => {
      idx.value = deck?.getSlidePastCount(event?.currentSlide) ?? 0;
      total.value = Math.max(1, deck?.getTotalSlides() ?? 1);
      if (event?.currentSlide) {
        event.currentSlide.scrollTop = 0;
      }
    });
    deck.on('overviewshown', () => {
      isOverview.value = true;
    });
    deck.on('overviewhidden', () => {
      isOverview.value = false;
    });
    total.value = Math.max(1, deck.getTotalSlides());
  }

  window.addEventListener('keydown', onKey, true);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('touchmove', onTouchMove, { passive: true });
  document.addEventListener('mouseleave', onPointerLeaveWindow);
  bumpHudActivity();

  try {
    const win = getCurrentWindow();
    await new Promise((r) => setTimeout(r, 100));
    await win.setFullscreen(true);
  } catch {}
});

onBeforeUnmount(() => {
  pauseTimer();
  if (hudIdleTimer) {
    clearTimeout(hudIdleTimer);
    hudIdleTimer = null;
  }
  if (laserRafId !== null) {
    cancelAnimationFrame(laserRafId);
    laserRafId = null;
  }
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('touchmove', onTouchMove);
  document.removeEventListener('mouseleave', onPointerLeaveWindow);
  if (deck) {
    deck.destroy();
    deck = null;
  }
});
</script>

<template>
  <div
    ref="containerRef"
    class="reveal solomd-slideshow"
    :class="{ 'is-laser-active': laserActive }"
  >
    <div ref="slidesRef" class="slides" />

    <!-- Laser Pointer Overlay Layer (pointer-events: none) -->
    <div
      v-if="laserActive"
      class="slide__laser-layer"
      aria-hidden="true"
    >
      <div
        v-show="laserVisible"
        class="slide__laser-halo"
        :style="{ transform: `translate3d(${laserX}px, ${laserY}px, 0)` }"
      />
      <div
        v-show="laserVisible"
        class="slide__laser-dot"
        :style="{ transform: `translate3d(${laserX}px, ${laserY}px, 0)` }"
      />
    </div>

    <!-- Bottom-Centered Aurora Glass Presenter HUD -->
    <div
      class="slide__hud"
      :class="{ 'is-idle': hudIdle }"
      @click.stop
      @pointerenter="onHudEnter"
      @pointerleave="onHudLeave"
    >
      <div class="slide__hud-capsule">
        <!-- Prev / Slide Counter / Next -->
        <div class="slide__hud-group slide__hud-nav">
          <button
            class="slide__hud-icon-btn"
            :disabled="idx <= 0"
            :title="t('slideshowHud.prev')"
            :aria-label="t('slideshowHud.prev')"
            @click.stop="goPrev"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>

          <span class="slide__pos">
            <span class="slide__pos-cur">{{ idx + 1 }}</span>
            <span class="slide__pos-sep">/</span>
            <span class="slide__pos-total">{{ total }}</span>
          </span>

          <button
            class="slide__hud-icon-btn"
            :disabled="idx >= total - 1"
            :title="t('slideshowHud.next')"
            :aria-label="t('slideshowHud.next')"
            @click.stop="goNext"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </div>

        <span class="slide__hud-divider" />

        <!-- Presenter Timer -->
        <div class="slide__hud-group slide__hud-timer-wrap">
          <button
            class="slide__hud-btn slide__hud-timer"
            :class="{ 'is-running': timerRunning }"
            :title="timerRunning ? t('slideshowHud.timerPause') : t('slideshowHud.timerStart')"
            :aria-label="timerRunning ? t('slideshowHud.timerPause') : t('slideshowHud.timerStart')"
            @click.stop="toggleTimer"
            @dblclick.stop="resetTimer"
          >
            <span class="slide__timer-dot" :class="{ 'is-running': timerRunning }" />
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="13" r="8" />
              <polyline points="12 9 12 13 15 15" />
              <line x1="9" y1="2" x2="15" y2="2" />
            </svg>
            <span class="slide__timer-val">{{ formattedTimer }}</span>
          </button>

          <button
            v-if="elapsedSeconds > 0"
            class="slide__hud-icon-btn slide__hud-reset"
            :title="t('slideshowHud.timerReset')"
            :aria-label="t('slideshowHud.timerReset')"
            @click.stop="resetTimer"
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <polyline points="3 3 3 8 8 8" />
            </svg>
          </button>
        </div>

        <span class="slide__hud-divider" />

        <!-- Laser Pointer Toggle (L) -->
        <button
          class="slide__hud-btn slide__hud-laser"
          :class="{ 'is-active': laserActive }"
          :title="laserActive ? t('slideshowHud.laserOn') : t('slideshowHud.laserOff')"
          :aria-label="laserActive ? t('slideshowHud.laserOn') : t('slideshowHud.laserOff')"
          :aria-pressed="laserActive"
          @click.stop="toggleLaser"
        >
          <span class="slide__laser-indicator" :class="{ 'is-active': laserActive }" />
          <kbd>L</kbd>
        </button>

        <!-- Overview Grid Toggle (O) -->
        <button
          class="slide__hud-btn"
          :class="{ 'is-active': isOverview }"
          :title="t('slideshowHud.overview')"
          :aria-label="t('slideshowHud.overview')"
          :aria-pressed="isOverview"
          @click.stop="toggleOverview"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="14" width="7" height="7" rx="1.5" />
            <rect x="3" y="14" width="7" height="7" rx="1.5" />
          </svg>
        </button>

        <!-- Fullscreen Toggle (F) -->
        <button
          class="slide__hud-btn"
          :title="t('slideshowHud.fullscreen')"
          :aria-label="t('slideshowHud.fullscreen')"
          @click.stop="toggleFullscreen"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 3 21 3 21 9" />
            <polyline points="9 21 3 21 3 15" />
            <line x1="21" y1="3" x2="14" y2="10" />
            <line x1="3" y1="21" x2="10" y2="14" />
          </svg>
          <kbd>F</kbd>
        </button>

        <!-- Shortcuts Help (?) -->
        <button
          class="slide__hud-btn"
          :class="{ 'is-active': showHelp }"
          :title="t('slideshowHud.help')"
          :aria-label="t('slideshowHud.help')"
          @click.stop="showHelp = !showHelp"
        >
          <kbd>?</kbd>
        </button>

        <span class="slide__hud-divider" />

        <!-- Exit Slideshow (Esc) -->
        <button
          class="slide__hud-btn slide__hud-btn--exit"
          :title="t('slideshowHud.exit')"
          :aria-label="t('slideshowHud.exit')"
          @click.stop="exitShow"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
          <kbd>Esc</kbd>
        </button>
      </div>
    </div>

    <!-- Localized Shortcuts Help Modal -->
    <Transition name="slide-help-pop">
      <div v-if="showHelp" class="slide__help" @click.self="showHelp = false">
        <div class="slide__help-card">
          <div class="slide__help-head">
            <h2>{{ t('slideshowHud.help') }}</h2>
            <button
              class="slide__help-close"
              :aria-label="t('common.close')"
              @click="showHelp = false"
            >
              ✕
            </button>
          </div>
          <table>
            <tbody>
              <tr>
                <td>{{ t('slideshowHud.next') }}</td>
                <td><kbd>→</kbd> <kbd>↓</kbd> <kbd>Space</kbd> <kbd>PageDown</kbd></td>
              </tr>
              <tr>
                <td>{{ t('slideshowHud.prev') }}</td>
                <td><kbd>←</kbd> <kbd>↑</kbd> <kbd>PageUp</kbd></td>
              </tr>
              <tr>
                <td>{{ t('slideshowHud.firstLast') }}</td>
                <td><kbd>Home</kbd> / <kbd>End</kbd></td>
              </tr>
              <tr>
                <td>{{ t('slideshowHud.laserOff') }}</td>
                <td><kbd>L</kbd></td>
              </tr>
              <tr>
                <td>{{ t('slideshowHud.overview') }}</td>
                <td><kbd>O</kbd></td>
              </tr>
              <tr>
                <td>{{ t('slideshowHud.fullscreen') }}</td>
                <td><kbd>F</kbd> / <kbd>F11</kbd></td>
              </tr>
              <tr>
                <td>{{ t('slideshowHud.help') }}</td>
                <td><kbd>?</kbd></td>
              </tr>
              <tr>
                <td>{{ t('slideshowHud.exit') }}</td>
                <td><kbd>Esc</kbd></td>
              </tr>
              <tr>
                <td>{{ t('slideshowHud.verticalSlides') }}</td>
                <td><code>--</code> {{ t('slideshowHud.separator') }}</td>
              </tr>
            </tbody>
          </table>
          <p class="slide__help-foot">
            {{ t('slideshowHud.helpTip') }}
          </p>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.solomd-slideshow {
  position: fixed;
  inset: 0;
  background: radial-gradient(circle at 50% 25%, #1e222d 0%, #111318 100%);
  color: #f1f5f9;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif;
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

.solomd-slideshow.is-laser-active {
  cursor: none;
}

.solomd-slideshow.is-laser-active .slide__hud,
.solomd-slideshow.is-laser-active .slide__help {
  cursor: default;
}

/* Reveal progress bar in Catstep MD brand theme */
.solomd-slideshow :deep(.reveal .progress) {
  height: 3px;
  background: rgba(255, 255, 255, 0.08);
}
.solomd-slideshow :deep(.reveal .progress span) {
  background: linear-gradient(90deg, #ff9f40, #ff7a18);
}

.solomd-slideshow :deep(.slides) {
  text-align: left !important;
}

.solomd-slideshow :deep(.slides section) {
  height: 720px;
  max-height: 720px;
  box-sizing: border-box;
  overflow-y: auto;
  overflow-x: hidden;
  top: 0 !important;
  font-size: clamp(17px, 1.8vw, 24px);
  line-height: 1.68;
  padding: 24px 44px 72px;
  text-align: left;
  letter-spacing: 0.005em;
  word-break: normal;
  overflow-wrap: break-word;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 159, 64, 0.4) transparent;
}
.solomd-slideshow :deep(.slides section)::-webkit-scrollbar {
  width: 6px;
}
.solomd-slideshow :deep(.slides section)::-webkit-scrollbar-track {
  background: transparent;
}
.solomd-slideshow :deep(.slides section)::-webkit-scrollbar-thumb {
  background: rgba(255, 159, 64, 0.35);
  border-radius: 4px;
}
.solomd-slideshow :deep(.slides section)::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 159, 64, 0.65);
}

/* Title Slide / Cover Slide (starts with h1) */
.solomd-slideshow :deep(section:has(> h1:first-child)) {
  display: flex !important;
  flex-direction: column !important;
  justify-content: center !important;
  min-height: 100% !important;
  text-align: center;
}
.solomd-slideshow :deep(section:has(> h1:first-child) h1) {
  margin-top: 0;
  margin-bottom: 0.6em;
}
.solomd-slideshow :deep(section:has(> h1:first-child) p) {
  text-align: center;
  max-width: 920px;
  margin-left: auto;
  margin-right: auto;
  color: #94a3b8;
  font-size: 1.15em;
  line-height: 1.8;
}

.solomd-slideshow :deep(h1) {
  font-size: clamp(32px, 3.6vw, 48px);
  margin: 0 0 0.55em;
  text-align: center;
  font-weight: 800;
  text-transform: none;
  line-height: 1.28;
  letter-spacing: -0.015em;
  color: #ffffff;
  text-wrap: balance;
}

.solomd-slideshow :deep(h2) {
  font-size: clamp(22px, 2.4vw, 32px);
  margin: 0 0 0.45em;
  font-weight: 700;
  text-transform: none;
  line-height: 1.35;
  color: #f8fafc;
  letter-spacing: -0.01em;
  display: flex;
  align-items: center;
  gap: 12px;
}
.solomd-slideshow :deep(h2::before) {
  content: '';
  display: inline-block;
  width: 6px;
  height: 0.85em;
  background: linear-gradient(180deg, #ff9f40, #ff7a18);
  border-radius: 3px;
  flex-shrink: 0;
}

.solomd-slideshow :deep(h3) {
  font-size: clamp(16px, 1.7vw, 22px);
  margin: 0.4em 0 0.22em;
  font-weight: 600;
  color: #e2e8f0;
  text-transform: none;
}

.solomd-slideshow :deep(p),
.solomd-slideshow :deep(ul),
.solomd-slideshow :deep(ol) {
  font-size: 1em;
  margin: 0.45em 0;
  line-height: 1.65;
  color: #cbd5e1;
}

.solomd-slideshow :deep(ul),
.solomd-slideshow :deep(ol) {
  padding-left: 1.2em;
}

.solomd-slideshow :deep(li) {
  margin: 0.28em 0;
  line-height: 1.62;
}
.solomd-slideshow :deep(li::marker) {
  color: #ff9f40;
}

.solomd-slideshow :deep(strong),
.solomd-slideshow :deep(b) {
  color: #ffffff;
  font-weight: 600;
}

.solomd-slideshow :deep(code) {
  background: rgba(255, 255, 255, 0.09);
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: #fed7aa;
  padding: 0.15em 0.45em;
  border-radius: 6px;
  font-family: 'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.88em;
}

.solomd-slideshow :deep(pre) {
  background: #0d1117 !important;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 10px;
  padding: 12px 18px;
  margin: 0.45em 0;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  overflow-x: auto;
  font-size: 0.72em;
  line-height: 1.45;
  font-family: 'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.solomd-slideshow :deep(pre code) {
  background: transparent;
  border: none;
  color: inherit;
  padding: 0;
  font-size: 1em;
  display: block;
}

.solomd-slideshow :deep(blockquote) {
  background: rgba(255, 159, 64, 0.08);
  border-left: 4px solid #ff9f40;
  border-radius: 0 10px 10px 0;
  padding: 14px 20px;
  margin: 1.2em 0;
  color: #fed7aa;
  font-style: normal;
  line-height: 1.7;
}

.solomd-slideshow :deep(table) {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  border-radius: 10px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.1);
  margin: 1.2em 0;
  font-size: 0.88em;
}
.solomd-slideshow :deep(th) {
  background: rgba(255, 159, 64, 0.12);
  color: #ffffff;
  font-weight: 600;
  padding: 12px 18px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
}
.solomd-slideshow :deep(td) {
  padding: 12px 18px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  color: #e2e8f0;
}
.solomd-slideshow :deep(tr:last-child td) {
  border-bottom: none;
}

.solomd-slideshow :deep(img) {
  max-width: 100%;
  height: auto;
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
}
.solomd-slideshow :deep(a) {
  color: #ff9f40;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.solomd-slideshow :deep(hr) {
  border: none;
  border-top: 1px solid rgba(255, 255, 255, 0.15);
  margin: 1.5em 0;
}

/* ── Laser Pointer Overlay ───────────────────────────────────────────────── */
.slide__laser-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 160;
  overflow: hidden;
}

.slide__laser-halo {
  position: fixed;
  top: 0;
  left: 0;
  width: 34px;
  height: 34px;
  margin-left: -17px;
  margin-top: -17px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(255, 59, 48, 0.52) 0%, rgba(255, 45, 85, 0.18) 48%, transparent 74%);
  filter: blur(2px);
  will-change: transform;
}

.slide__laser-dot {
  position: fixed;
  top: 0;
  left: 0;
  width: 11px;
  height: 11px;
  margin-left: -5.5px;
  margin-top: -5.5px;
  border-radius: 50%;
  background: radial-gradient(circle, #fff5f5 0%, #ff3b30 48%, #dc2626 100%);
  box-shadow:
    0 0 8px 2px rgba(255, 59, 48, 0.92),
    0 0 20px 6px rgba(255, 45, 85, 0.55);
  will-change: transform;
}

/* ── Bottom-Centered Aurora Glass Presenter HUD ──────────────────────────── */
.slide__hud {
  position: fixed;
  bottom: max(18px, env(safe-area-inset-bottom, 0px));
  left: 50%;
  transform: translateX(-50%);
  z-index: 170;
  max-width: calc(100vw - 24px);
  transition: opacity 0.36s ease, transform 0.36s cubic-bezier(0.22, 1, 0.36, 1);
}

.slide__hud.is-idle {
  opacity: 0.24;
  transform: translateX(-50%) translateY(5px);
}

.slide__hud:hover,
.slide__hud:focus-within {
  opacity: 1;
  transform: translateX(-50%) translateY(0);
}

.slide__hud-capsule {
  display: flex;
  align-items: center;
  gap: 6px;
  background:
    linear-gradient(135deg, rgba(30, 35, 48, 0.86) 0%, rgba(18, 21, 30, 0.88) 100%);
  backdrop-filter: blur(24px) saturate(190%);
  -webkit-backdrop-filter: blur(24px) saturate(190%);
  border: 1px solid rgba(255, 165, 77, 0.28);
  border-radius: 9999px;
  padding: 5px 10px;
  box-shadow:
    0 14px 36px rgba(0, 0, 0, 0.5),
    0 0 0 1px rgba(255, 255, 255, 0.06),
    inset 0 1px 0 rgba(255, 255, 255, 0.14);
  user-select: none;
  white-space: nowrap;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}

.slide__hud-capsule:hover {
  border-color: rgba(255, 165, 77, 0.45);
  box-shadow:
    0 16px 42px rgba(0, 0, 0, 0.58),
    0 0 18px rgba(255, 159, 64, 0.14),
    inset 0 1px 0 rgba(255, 255, 255, 0.18);
}

.slide__hud-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.slide__pos {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  font-size: 12.5px;
  color: rgba(255, 255, 255, 0.88);
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 5px;
  min-width: 42px;
  justify-content: center;
}
.slide__pos-cur {
  color: #ff9f40;
  font-weight: 700;
}
.slide__pos-sep {
  color: rgba(255, 255, 255, 0.32);
  font-size: 11px;
}
.slide__pos-total {
  color: rgba(255, 255, 255, 0.6);
}

.slide__hud-divider {
  width: 1px;
  height: 15px;
  background: rgba(255, 255, 255, 0.14);
  margin: 0 2px;
  flex-shrink: 0;
}

.slide__hud-icon-btn {
  background: transparent;
  border: 1px solid transparent;
  outline: none;
  cursor: pointer;
  width: 26px;
  height: 26px;
  border-radius: 9999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.78);
  transition: background-color 0.15s ease, color 0.15s ease, transform 0.12s ease;
}
.slide__hud-icon-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}
.slide__hud-icon-btn:active:not(:disabled) {
  transform: scale(0.92);
}
.slide__hud-icon-btn:disabled {
  opacity: 0.3;
  cursor: default;
}

.slide__hud-btn {
  background: transparent;
  border: 1px solid transparent;
  outline: none;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border-radius: 9999px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.76);
  transition: all 0.16s ease;
}
.slide__hud-btn:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}
.slide__hud-btn:active {
  transform: scale(0.95);
}
.slide__hud-btn.is-active {
  background: rgba(255, 159, 64, 0.2);
  border-color: rgba(255, 159, 64, 0.42);
  color: #fed7aa;
}

.slide__hud-btn kbd {
  background: rgba(255, 255, 255, 0.11);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 4px;
  padding: 0px 4px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.88);
  line-height: 1.45;
}

/* Presenter Timer styling */
.slide__hud-timer {
  font-variant-numeric: tabular-nums;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  font-weight: 600;
  padding: 0 10px;
}
.slide__hud-timer.is-running {
  background: rgba(16, 185, 129, 0.16);
  border-color: rgba(16, 185, 129, 0.36);
  color: #a7f3d0;
}
.slide__timer-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.35);
  transition: background-color 0.2s ease, box-shadow 0.2s ease;
}
.slide__timer-dot.is-running {
  background: #34d399;
  box-shadow: 0 0 8px rgba(52, 211, 153, 0.85);
  animation: slidePulse 1.6s ease-in-out infinite;
}
.slide__timer-val {
  letter-spacing: 0.02em;
}
.slide__hud-reset {
  width: 22px;
  height: 22px;
  color: rgba(255, 255, 255, 0.6);
}

/* Laser Toggle Button */
.slide__laser-indicator {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: rgba(248, 113, 113, 0.72);
  box-shadow: 0 0 6px rgba(248, 113, 113, 0.45);
  transition: transform 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease;
}
.slide__hud-laser.is-active {
  background: rgba(239, 68, 68, 0.24);
  border-color: rgba(248, 113, 113, 0.56);
  color: #fecaca;
  box-shadow: 0 0 14px rgba(239, 68, 68, 0.28);
}
.slide__laser-indicator.is-active {
  background: #ff3b30;
  transform: scale(1.15);
  box-shadow: 0 0 10px 2px rgba(255, 59, 48, 0.92);
}

.slide__hud-btn--exit:hover {
  background: rgba(239, 68, 68, 0.22);
  border-color: rgba(239, 68, 68, 0.38);
  color: #fca5a5;
}
.slide__hud-btn--exit:hover kbd {
  border-color: rgba(239, 68, 68, 0.4);
  color: #fca5a5;
}

@keyframes slidePulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.85); }
}

/* Help Modal Card */
.slide__help {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.72);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 200;
}
.slide__help-card {
  background: rgba(24, 28, 38, 0.9);
  backdrop-filter: blur(24px) saturate(180%);
  -webkit-backdrop-filter: blur(24px) saturate(180%);
  border: 1px solid rgba(255, 165, 77, 0.3);
  padding: 26px 32px;
  border-radius: 17px;
  max-width: 600px;
  width: min(92vw, 600px);
  max-height: 86vh;
  overflow-y: auto;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.62);
  color: #f1f5f9;
}
.slide__help-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 18px;
}
.slide__help-head h2 {
  margin: 0;
  font-size: 19px;
  font-weight: 700;
  color: #ff9f40;
}
.slide__help-close {
  background: rgba(255, 255, 255, 0.08);
  border: none;
  color: #94a3b8;
  font-size: 14px;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.15s;
}
.slide__help-close:hover {
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
}
.slide__help-card table {
  width: 100%;
  border-collapse: collapse;
  margin-bottom: 14px;
}
.slide__help-card td {
  padding: 8px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 13.5px;
}
.slide__help-card td:first-child {
  color: #94a3b8;
  width: 45%;
}
.slide__help-card td:last-child {
  text-align: right;
}
.slide__help-card kbd {
  background: rgba(255, 255, 255, 0.1);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 4px;
  padding: 2px 7px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: #f8fafc;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  margin-left: 4px;
}
.slide__help-foot {
  margin: 12px 0 0;
  font-size: 12.5px;
  color: #94a3b8;
  line-height: 1.6;
  background: rgba(255, 255, 255, 0.03);
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.06);
}

.slide-help-pop-enter-active {
  transition: opacity 0.2s ease;
}
.slide-help-pop-leave-active {
  transition: opacity 0.15s ease;
}
.slide-help-pop-enter-active .slide__help-card {
  transition: transform 0.24s var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), opacity 0.2s ease;
}
.slide-help-pop-leave-active .slide__help-card {
  transition: transform 0.15s ease, opacity 0.15s ease;
}
.slide-help-pop-enter-from,
.slide-help-pop-leave-to {
  opacity: 0;
}
.slide-help-pop-enter-from .slide__help-card {
  opacity: 0;
  transform: scale(0.96) translateY(8px);
}
.slide-help-pop-leave-to .slide__help-card {
  opacity: 0;
  transform: scale(0.98) translateY(4px);
}

@media (max-width: 768px) {
  .slide__hud {
    bottom: max(12px, env(safe-area-inset-bottom, 0px));
  }
  .slide__hud-capsule {
    gap: 3px;
    padding: 4px 7px;
  }
  .slide__hud-btn {
    padding: 0 7px;
    height: 26px;
  }
  .slide__hud-btn kbd {
    display: none;
  }
  .slide__hud-divider {
    margin: 0 1px;
  }
  .slide__pos {
    min-width: 34px;
    font-size: 11.5px;
    padding: 0 2px;
  }
  .slide__hud-timer {
    padding: 0 6px;
    font-size: 11.5px;
  }
  .slide__help-card {
    padding: 20px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .slide-help-pop-enter-active,
  .slide-help-pop-leave-active,
  .slide-help-pop-enter-active .slide__help-card,
  .slide-help-pop-leave-active .slide__help-card,
  .slide__hud,
  .slide__hud-capsule,
  .slide__hud-btn,
  .slide__help-close,
  .slide__timer-dot.is-running {
    transition-duration: 0.01ms !important;
    animation: none !important;
  }
}
</style>

<style>
/* Narrow-viewport & landscape phone overrides (unscoped to avoid :global inside scoped) */
:root.narrow-viewport .solomd-slideshow .slide__hud {
  bottom: max(10px, env(safe-area-inset-bottom, 0px));
  max-width: calc(100vw - 16px);
}
:root.narrow-viewport .solomd-slideshow .slide__hud-capsule {
  gap: 2px;
  padding: 4px 6px;
}
:root.narrow-viewport .solomd-slideshow .slide__hud-btn {
  padding: 0 6px;
  height: 26px;
}
:root.narrow-viewport .solomd-slideshow .slide__hud-btn kbd {
  display: none;
}
:root.narrow-viewport .solomd-slideshow .slide__hud-timer svg {
  display: none;
}
:root.narrow-viewport .solomd-slideshow .slide__help-card {
  padding: 18px 16px;
}
</style>
