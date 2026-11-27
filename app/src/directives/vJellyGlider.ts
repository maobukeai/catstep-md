import type { ObjectDirective } from 'vue';

export type JellyGliderVariant = 'pill' | 'accent-pill' | 'bar' | 'row';

export interface JellyGliderOptions {
  variant?: JellyGliderVariant;
  activeSelector?: string;
  dot?: boolean;
  barHeight?: number;
  insetX?: number;
  insetY?: number;
}

export type JellyGliderBinding = JellyGliderVariant | JellyGliderOptions | undefined;

export interface NormalizedJellyOptions {
  variant: JellyGliderVariant;
  activeSelector: string;
  dot: boolean;
  barHeight: number;
  insetX: number;
  insetY: number;
}

export interface RectInput {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface HostBoxInput {
  left: number;
  top: number;
  scrollLeft: number;
  scrollTop: number;
  clientLeft: number;
  clientTop: number;
}

export interface GliderGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  dotX: number;
  dotY: number;
}

export const DEFAULT_ACTIVE_SELECTOR =
  '.is-active, .active, [aria-selected="true"], [aria-pressed="true"], [class*="--active"]';

export function normalizeJellyOptions(binding: JellyGliderBinding): NormalizedJellyOptions {
  if (typeof binding === 'string') {
    return {
      variant: binding,
      activeSelector: DEFAULT_ACTIVE_SELECTOR,
      dot: binding === 'row',
      barHeight: 2,
      insetX: 0,
      insetY: 0,
    };
  }
  const variant = binding?.variant ?? 'pill';
  return {
    variant,
    activeSelector: binding?.activeSelector ?? DEFAULT_ACTIVE_SELECTOR,
    dot: binding?.dot ?? variant === 'row',
    barHeight: binding?.barHeight ?? 2,
    insetX: binding?.insetX ?? 0,
    insetY: binding?.insetY ?? 0,
  };
}

export function resolveActiveElement(host: HTMLElement, selector: string): HTMLElement | null {
  const candidates = host.querySelectorAll<HTMLElement>(selector);
  for (const el of candidates) {
    if (!el.hasAttribute('data-jelly-el')) return el;
  }
  return null;
}

export function computeGliderRect(
  target: RectInput,
  host: HostBoxInput,
  opts: NormalizedJellyOptions,
): GliderGeometry | null {
  if (target.width <= 0 || target.height <= 0) return null;

  const baseX = target.left - host.left + host.scrollLeft - host.clientLeft;
  const baseY = target.top - host.top + host.scrollTop - host.clientTop;
  const width = Math.max(0, target.width - opts.insetX * 2);

  if (opts.variant === 'bar') {
    return {
      x: baseX + opts.insetX,
      y: baseY + target.height - opts.barHeight,
      width,
      height: opts.barHeight,
      dotX: baseX + 3,
      dotY: baseY + (target.height - 5) / 2,
    };
  }

  const height = Math.max(0, target.height - opts.insetY * 2);
  return {
    x: baseX + opts.insetX,
    y: baseY + opts.insetY,
    width,
    height,
    dotX: baseX + 3,
    dotY: baseY + (target.height - 5) / 2,
  };
}

interface JellyState {
  opts: NormalizedJellyOptions;
  gliderEl: HTMLSpanElement;
  dotEl: HTMLSpanElement | null;
  ready: boolean;
  lastActiveEl: HTMLElement | null;
  rafId: number;
  stretchTimer: ReturnType<typeof setTimeout> | null;
  mutationObserver: MutationObserver | null;
  resizeObserver: ResizeObserver | null;
  sync: (allowStretch: boolean) => void;
}

const STATE_KEY = Symbol('catstepJellyState');

function attachGlider(host: HTMLElement, binding: JellyGliderBinding) {
  let opts = normalizeJellyOptions(binding);

  if (typeof window !== 'undefined' && window.getComputedStyle(host).position === 'static') {
    host.style.position = 'relative';
    host.dataset.jellyPosPatched = 'true';
  }
  host.dataset.jellyHost = opts.variant;

  const gliderEl = document.createElement('span');
  gliderEl.className = 'catstep-jelly-glider';
  gliderEl.setAttribute('data-jelly-el', 'true');
  gliderEl.setAttribute('aria-hidden', 'true');
  const gliderInner = document.createElement('span');
  gliderInner.className = 'catstep-jelly-glider__inner';
  gliderEl.appendChild(gliderInner);

  let dotEl: HTMLSpanElement | null = null;
  if (opts.dot) {
    dotEl = document.createElement('span');
    dotEl.className = 'catstep-jelly-dot';
    dotEl.setAttribute('data-jelly-el', 'true');
    dotEl.setAttribute('aria-hidden', 'true');
    const dotInner = document.createElement('span');
    dotInner.className = 'catstep-jelly-dot__inner';
    dotEl.appendChild(dotInner);
  }

  host.insertBefore(gliderEl, host.firstChild);
  if (dotEl) host.insertBefore(dotEl, gliderEl.nextSibling);

  const state: JellyState = {
    opts,
    gliderEl,
    dotEl,
    ready: false,
    lastActiveEl: null,
    rafId: 0,
    stretchTimer: null,
    mutationObserver: null,
    resizeObserver: null,
    sync(allowStretch: boolean) {
      opts = state.opts;
      const activeEl = resolveActiveElement(host, opts.activeSelector);
      if (!activeEl) {
        gliderEl.style.opacity = '0';
        if (dotEl) dotEl.style.opacity = '0';
        state.lastActiveEl = null;
        delete host.dataset.jellyReady;
        return;
      }

      const targetRect = activeEl.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      const geom = computeGliderRect(
        targetRect,
        {
          left: hostRect.left,
          top: hostRect.top,
          scrollLeft: host.scrollLeft,
          scrollTop: host.scrollTop,
          clientLeft: host.clientLeft,
          clientTop: host.clientTop,
        },
        opts,
      );

      if (!geom) {
        gliderEl.style.opacity = '0';
        if (dotEl) dotEl.style.opacity = '0';
        delete host.dataset.jellyReady;
        return;
      }

      const prevActive = state.lastActiveEl;
      state.lastActiveEl = activeEl;

      gliderEl.style.transform = `translate3d(${geom.x}px, ${geom.y}px, 0)`;
      gliderEl.style.width = `${geom.width}px`;
      gliderEl.style.height = `${geom.height}px`;
      gliderEl.style.opacity = '1';

      if (dotEl) {
        dotEl.style.transform = `translate3d(${geom.dotX}px, ${geom.dotY}px, 0)`;
        dotEl.style.opacity = '1';
      }

      host.dataset.jellyReady = 'true';

      if (!state.ready) {
        requestAnimationFrame(() => {
          state.ready = true;
          gliderEl.classList.add('is-ready');
          dotEl?.classList.add('is-ready');
        });
        return;
      }

      if (allowStretch && prevActive && prevActive !== activeEl) {
        gliderEl.classList.remove('is-stretching-x');
        dotEl?.classList.remove('is-stretching-y');
        if (state.stretchTimer) clearTimeout(state.stretchTimer);
        requestAnimationFrame(() => {
          if (opts.variant === 'row') {
            if (dotEl) dotEl.classList.add('is-stretching-y');
          } else {
            gliderEl.classList.add('is-stretching-x');
          }
          state.stretchTimer = setTimeout(() => {
            gliderEl.classList.remove('is-stretching-x');
            dotEl?.classList.remove('is-stretching-y');
            state.stretchTimer = null;
          }, 390);
        });
      }
    },
  };

  function scheduleSync(allowStretch: boolean) {
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.rafId = requestAnimationFrame(() => {
      state.rafId = 0;
      state.sync(allowStretch);
    });
  }

  if (typeof MutationObserver !== 'undefined') {
    state.mutationObserver = new MutationObserver(() => {
      scheduleSync(true);
    });
    state.mutationObserver.observe(host, {
      attributes: true,
      attributeFilter: ['class', 'aria-selected', 'aria-pressed'],
      childList: true,
      subtree: true,
    });
  }

  if (typeof ResizeObserver !== 'undefined') {
    state.resizeObserver = new ResizeObserver(() => {
      scheduleSync(false);
    });
    state.resizeObserver.observe(host);
  }

  (host as any)[STATE_KEY] = state;
  scheduleSync(false);
}

export const vJellyGlider: ObjectDirective<HTMLElement, JellyGliderBinding> = {
  mounted(el, binding) {
    attachGlider(el, binding.value);
  },
  updated(el, binding) {
    const state = (el as any)[STATE_KEY] as JellyState | undefined;
    if (!state) return;
    state.opts = normalizeJellyOptions(binding.value);
    el.dataset.jellyHost = state.opts.variant;
    requestAnimationFrame(() => state.sync(true));
  },
  unmounted(el) {
    const state = (el as any)[STATE_KEY] as JellyState | undefined;
    if (!state) return;
    state.mutationObserver?.disconnect();
    state.resizeObserver?.disconnect();
    if (state.rafId) cancelAnimationFrame(state.rafId);
    if (state.stretchTimer) clearTimeout(state.stretchTimer);
    state.gliderEl.remove();
    state.dotEl?.remove();
    delete el.dataset.jellyHost;
    delete el.dataset.jellyReady;
    if (el.dataset.jellyPosPatched === 'true') {
      el.style.position = '';
      delete el.dataset.jellyPosPatched;
    }
    delete (el as any)[STATE_KEY];
  },
};

declare module 'vue' {
  export interface ComponentCustomProperties {
    vJellyGlider: typeof vJellyGlider;
  }
  export interface GlobalDirectives {
    vJellyGlider: typeof vJellyGlider;
  }
}
