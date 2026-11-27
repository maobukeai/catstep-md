export interface SelectRectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface SelectMenuSizeLike {
  width: number;
  height: number;
}

export interface ViewportSizeLike {
  width: number;
  height: number;
}

export interface ComputedSelectMenuPosition {
  top: number;
  left: number;
  minWidth: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
}

export interface TypeAheadEntry {
  label: string;
  disabled: boolean;
}

const VIEWPORT_MARGIN = 8;
const MENU_GAP = 6;
const MIN_MENU_WIDTH = 148;
const MAX_MENU_HEIGHT = 320;
const MIN_MENU_HEIGHT = 120;

interface SelectShape {
  tagName?: string;
  disabled?: boolean;
  multiple?: boolean;
  size?: number;
  hasAttribute?: (name: string) => boolean;
}

export function shouldEnhanceSelect(el: EventTarget | null): el is HTMLSelectElement {
  if (!el || typeof el !== 'object') return false;
  const candidate = el as SelectShape;
  if (candidate.tagName !== 'SELECT') return false;
  if (candidate.disabled) return false;
  if (candidate.multiple) return false;
  if (typeof candidate.size === 'number' && candidate.size > 1) return false;
  if (typeof candidate.hasAttribute === 'function' && candidate.hasAttribute('data-native-select')) {
    return false;
  }
  return true;
}

export function computeSelectMenuPosition(
  triggerRect: SelectRectLike,
  menuSize: SelectMenuSizeLike,
  viewport: ViewportSizeLike,
): ComputedSelectMenuPosition {
  const minWidth = Math.max(Math.round(triggerRect.width), MIN_MENU_WIDTH);
  const effectiveWidth = Math.max(menuSize.width || 0, minWidth);

  const spaceBelow = Math.max(0, viewport.height - triggerRect.bottom - VIEWPORT_MARGIN);
  const spaceAbove = Math.max(0, triggerRect.top - VIEWPORT_MARGIN);

  const desiredHeight = Math.min(menuSize.height || MAX_MENU_HEIGHT, MAX_MENU_HEIGHT);
  const fitsBelow = spaceBelow >= desiredHeight + MENU_GAP;
  const placement: 'bottom' | 'top' =
    fitsBelow || spaceBelow >= spaceAbove ? 'bottom' : 'top';

  const availableSpace = placement === 'bottom' ? spaceBelow : spaceAbove;
  const maxHeight = Math.max(
    MIN_MENU_HEIGHT,
    Math.min(MAX_MENU_HEIGHT, Math.floor(availableSpace - MENU_GAP)),
  );

  const renderedHeight = Math.min(menuSize.height || maxHeight, maxHeight);
  let top =
    placement === 'bottom'
      ? triggerRect.bottom + MENU_GAP
      : triggerRect.top - MENU_GAP - renderedHeight;

  top = Math.max(
    VIEWPORT_MARGIN,
    Math.min(top, Math.max(VIEWPORT_MARGIN, viewport.height - renderedHeight - VIEWPORT_MARGIN)),
  );

  const maxLeft = Math.max(VIEWPORT_MARGIN, viewport.width - effectiveWidth - VIEWPORT_MARGIN);
  const left = Math.max(VIEWPORT_MARGIN, Math.min(Math.round(triggerRect.left), maxLeft));

  return {
    top: Math.round(top),
    left,
    minWidth,
    maxHeight,
    placement,
  };
}

export function findTypeAheadMatch(
  entries: readonly TypeAheadEntry[],
  query: string,
  startIndex: number,
): number {
  const needle = query.trim().toLowerCase();
  if (!needle || entries.length === 0) return -1;

  const len = entries.length;
  const normalizedStart = ((startIndex % len) + len) % len;

  for (let offset = 0; offset < len; offset++) {
    const idx = (normalizedStart + offset) % len;
    const entry = entries[idx];
    if (!entry.disabled && entry.label.trim().toLowerCase().startsWith(needle)) {
      return idx;
    }
  }

  for (let offset = 0; offset < len; offset++) {
    const idx = (normalizedStart + offset) % len;
    const entry = entries[idx];
    if (!entry.disabled && entry.label.trim().toLowerCase().includes(needle)) {
      return idx;
    }
  }

  return -1;
}

interface OptionItemRecord {
  optionIndex: number;
  label: string;
  value: string;
  disabled: boolean;
  el: HTMLButtonElement;
}

const CHECK_SVG =
  '<svg class="catstep-select-menu__check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';

let activeTeardown: (() => void) | null = null;

export function installGlobalSelectEnhancer(): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return () => {};
  }
  if (activeTeardown) {
    return activeTeardown;
  }

  let menuEl: HTMLDivElement | null = null;
  let listEl: HTMLDivElement | null = null;
  let gliderEl: HTMLDivElement | null = null;
  let activeSelect: HTMLSelectElement | null = null;
  let optionItems: OptionItemRecord[] = [];
  let highlightRecordIndex = -1;
  let typeAheadBuffer = '';
  let typeAheadTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPointerX = -1;
  let lastPointerY = -1;

  function ensureMenuDom(): {
    menu: HTMLDivElement;
    list: HTMLDivElement;
    glider: HTMLDivElement;
  } {
    if (menuEl && listEl && gliderEl) {
      return { menu: menuEl, list: listEl, glider: gliderEl };
    }

    const menu = document.createElement('div');
    menu.className = 'catstep-select-menu';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('tabindex', '-1');
    menu.setAttribute('data-no-drag', '');

    const list = document.createElement('div');
    list.className = 'catstep-select-menu__list';

    const glider = document.createElement('div');
    glider.className = 'catstep-select-menu__glider';
    glider.setAttribute('aria-hidden', 'true');
    list.appendChild(glider);

    menu.appendChild(list);

    menu.addEventListener('mousedown', (e) => {
      // Keep focus on the originating <select> while allowing option click.
      e.preventDefault();
    });

    menu.addEventListener('mousemove', (e) => {
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
    });

    menuEl = menu;
    listEl = list;
    gliderEl = glider;
    return { menu, list, glider };
  }

  function updateGliderToRecord(recordIndex: number, immediate = false) {
    if (!gliderEl || !listEl) return;
    if (recordIndex < 0 || recordIndex >= optionItems.length) {
      gliderEl.style.opacity = '0';
      return;
    }
    const targetBtn = optionItems[recordIndex].el;
    const top = targetBtn.offsetTop;
    const height = targetBtn.offsetHeight;
    if (height <= 0) {
      gliderEl.style.opacity = '0';
      return;
    }

    if (immediate) {
      gliderEl.style.transition = 'none';
    }
    gliderEl.style.height = `${height}px`;
    gliderEl.style.transform = `translateY(${top}px)`;
    gliderEl.style.opacity = '1';
    if (immediate) {
      void gliderEl.offsetHeight;
      gliderEl.style.transition = '';
    }
  }

  function setHighlightedRecord(recordIndex: number, scrollIntoView = false, immediate = false) {
    highlightRecordIndex = recordIndex;
    optionItems.forEach((item, idx) => {
      item.el.classList.toggle('is-highlighted', idx === recordIndex);
    });
    updateGliderToRecord(recordIndex, immediate);
    if (scrollIntoView && recordIndex >= 0 && recordIndex < optionItems.length) {
      optionItems[recordIndex].el.scrollIntoView({ block: 'nearest' });
    }
  }

  function positionMenu() {
    if (!activeSelect || !menuEl || !listEl) return;
    const triggerRect = activeSelect.getBoundingClientRect();

    // Temporarily lift height constraint to measure natural list height accurately.
    listEl.style.maxHeight = 'none';
    menuEl.style.minWidth = `${Math.max(Math.round(triggerRect.width), MIN_MENU_WIDTH)}px`;
    const naturalHeight = listEl.scrollHeight + 2;
    const naturalWidth = menuEl.offsetWidth;

    const pos = computeSelectMenuPosition(
      triggerRect,
      { width: naturalWidth, height: naturalHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );

    listEl.style.maxHeight = `${pos.maxHeight}px`;
    menuEl.style.minWidth = `${pos.minWidth}px`;
    menuEl.style.left = `${pos.left}px`;
    menuEl.style.top = `${pos.top}px`;
    menuEl.setAttribute('data-placement', pos.placement);
  }

  function renderOptions(select: HTMLSelectElement) {
    const { list, glider } = ensureMenuDom();
    while (list.lastChild && list.lastChild !== glider) {
      list.removeChild(list.lastChild);
    }
    optionItems = [];

    const selectedIdx = select.selectedIndex;
    let selectedRecordIdx = -1;
    let firstGroupSeen = false;

    const appendOptionEl = (opt: HTMLOptionElement, optIdx: number, inGroup: boolean) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'catstep-select-menu__option';
      if (inGroup) btn.classList.add('is-grouped');
      btn.setAttribute('role', 'option');
      const isSelected = optIdx === selectedIdx;
      const isDisabled = opt.disabled;
      if (isSelected) btn.classList.add('is-selected');
      if (isDisabled) btn.classList.add('is-disabled');
      btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      if (isDisabled) btn.disabled = true;

      const labelSpan = document.createElement('span');
      labelSpan.className = 'catstep-select-menu__label';
      labelSpan.textContent = opt.textContent ?? opt.label ?? '';
      btn.appendChild(labelSpan);

      if (isSelected) {
        btn.insertAdjacentHTML('beforeend', CHECK_SVG);
      }

      const recIdx = optionItems.length;
      const record: OptionItemRecord = {
        optionIndex: optIdx,
        label: labelSpan.textContent,
        value: opt.value,
        disabled: isDisabled,
        el: btn,
      };
      optionItems.push(record);
      if (isSelected) selectedRecordIdx = recIdx;

      btn.addEventListener('pointerenter', (e) => {
        if (record.disabled) return;
        if (e.clientX !== lastPointerX || e.clientY !== lastPointerY || lastPointerX === -1) {
          setHighlightedRecord(recIdx, false, false);
        }
      });

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (record.disabled) return;
        commitSelection(record);
      });

      list.appendChild(btn);
    };

    const children = Array.from(select.children);
    let runningOptIndex = 0;

    for (const child of children) {
      if (child.tagName === 'OPTGROUP') {
        const group = child as HTMLOptGroupElement;
        const header = document.createElement('div');
        header.className = 'catstep-select-menu__group';
        if (firstGroupSeen) header.classList.add('is-spaced');
        firstGroupSeen = true;
        header.textContent = group.label || '';
        list.appendChild(header);

        for (const optNode of Array.from(group.children)) {
          if (optNode.tagName === 'OPTION') {
            appendOptionEl(optNode as HTMLOptionElement, runningOptIndex++, true);
          }
        }
      } else if (child.tagName === 'OPTION') {
        appendOptionEl(child as HTMLOptionElement, runningOptIndex++, false);
      }
    }

    // Fallback if options were not direct children (defensive DOM handling)
    if (optionItems.length === 0 && select.options.length > 0) {
      for (let i = 0; i < select.options.length; i++) {
        appendOptionEl(select.options[i], i, false);
      }
    }

    const initialIndex =
      selectedRecordIdx >= 0
        ? selectedRecordIdx
        : optionItems.findIndex((o) => !o.disabled);

    return initialIndex;
  }

  function openMenu(select: HTMLSelectElement) {
    if (activeSelect && activeSelect !== select) {
      closeMenu();
    }

    const { menu } = ensureMenuDom();
    activeSelect = select;
    select.setAttribute('data-catstep-select-open', 'true');
    select.setAttribute('aria-expanded', 'true');

    const initialHighlight = renderOptions(select);
    if (!menu.parentNode) {
      document.body.appendChild(menu);
    }

    menu.classList.remove('is-open');
    positionMenu();

    if (initialHighlight >= 0) {
      setHighlightedRecord(initialHighlight, true, true);
    } else if (gliderEl) {
      gliderEl.style.opacity = '0';
    }

    // Re-position cleanly in case scrollIntoView shifted layout metrics.
    positionMenu();
    requestAnimationFrame(() => {
      menu.classList.add('is-open');
    });
  }

  function closeMenu() {
    if (typeAheadTimer) {
      clearTimeout(typeAheadTimer);
      typeAheadTimer = null;
    }
    typeAheadBuffer = '';

    if (activeSelect) {
      activeSelect.removeAttribute('data-catstep-select-open');
      activeSelect.setAttribute('aria-expanded', 'false');
      activeSelect = null;
    }

    if (menuEl && menuEl.parentNode) {
      menuEl.classList.remove('is-open');
      menuEl.parentNode.removeChild(menuEl);
    }
    optionItems = [];
    highlightRecordIndex = -1;
  }

  function commitSelection(record: OptionItemRecord) {
    const select = activeSelect;
    if (!select) return;

    const prevIndex = select.selectedIndex;
    const prevValue = select.value;

    select.selectedIndex = record.optionIndex;
    if (select.value !== record.value) {
      select.value = record.value;
    }

    closeMenu();
    select.focus({ preventScroll: true });

    if (prevIndex !== record.optionIndex || prevValue !== select.value) {
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function moveHighlight(delta: number) {
    if (optionItems.length === 0) return;
    const len = optionItems.length;
    let idx = highlightRecordIndex;
    for (let step = 0; step < len; step++) {
      idx = idx < 0 ? (delta > 0 ? 0 : len - 1) : (idx + delta + len) % len;
      if (!optionItems[idx].disabled) {
        setHighlightedRecord(idx, true, false);
        return;
      }
    }
  }

  function jumpToEdge(toEnd: boolean) {
    if (optionItems.length === 0) return;
    if (toEnd) {
      for (let i = optionItems.length - 1; i >= 0; i--) {
        if (!optionItems[i].disabled) {
          setHighlightedRecord(i, true, false);
          return;
        }
      }
    } else {
      for (let i = 0; i < optionItems.length; i++) {
        if (!optionItems[i].disabled) {
          setHighlightedRecord(i, true, false);
          return;
        }
      }
    }
  }

  function onDocMouseDown(e: MouseEvent) {
    if (e.button !== 0) return;
    if (!shouldEnhanceSelect(e.target)) return;
    const select = e.target;
    e.preventDefault();
    select.focus({ preventScroll: true });
    if (activeSelect === select) {
      closeMenu();
    } else {
      openMenu(select);
    }
  }

  function onDocPointerDown(e: PointerEvent) {
    if (!activeSelect) return;
    const t = e.target as Node | null;
    if (!t) return;
    if (t === activeSelect || activeSelect.contains(t)) return;
    if (menuEl && menuEl.contains(t)) return;
    closeMenu();
  }

  function onDocKeyDown(e: KeyboardEvent) {
    if (activeSelect) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const sel = activeSelect;
        closeMenu();
        sel.focus({ preventScroll: true });
        return;
      }
      if (e.key === 'Tab') {
        closeMenu();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopImmediatePropagation();
        moveHighlight(1);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopImmediatePropagation();
        moveHighlight(-1);
        return;
      }
      if (e.key === 'Home') {
        e.preventDefault();
        e.stopImmediatePropagation();
        jumpToEdge(false);
        return;
      }
      if (e.key === 'End') {
        e.preventDefault();
        e.stopImmediatePropagation();
        jumpToEdge(true);
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (highlightRecordIndex >= 0 && highlightRecordIndex < optionItems.length) {
          const rec = optionItems[highlightRecordIndex];
          if (!rec.disabled) commitSelection(rec);
        } else {
          closeMenu();
        }
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        typeAheadBuffer += e.key;
        if (typeAheadTimer) clearTimeout(typeAheadTimer);
        typeAheadTimer = setTimeout(() => {
          typeAheadBuffer = '';
          typeAheadTimer = null;
        }, 600);
        const startFrom =
          typeAheadBuffer.length === 1
            ? highlightRecordIndex + 1
            : Math.max(0, highlightRecordIndex);
        const matchIdx = findTypeAheadMatch(optionItems, typeAheadBuffer, startFrom);
        if (matchIdx >= 0) {
          setHighlightedRecord(matchIdx, true, false);
        }
        return;
      }
      return;
    }

    if (shouldEnhanceSelect(e.target)) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        openMenu(e.target);
      }
    }
  }

  function onDocScroll(e: Event) {
    if (!activeSelect) return;
    const t = e.target as Node | null;
    if (t && menuEl && (t === menuEl || menuEl.contains(t))) {
      return;
    }
    closeMenu();
  }

  function onWindowBlurOrResize() {
    if (activeSelect) closeMenu();
  }

  document.addEventListener('mousedown', onDocMouseDown, true);
  document.addEventListener('pointerdown', onDocPointerDown, true);
  window.addEventListener('keydown', onDocKeyDown, true);
  document.addEventListener('scroll', onDocScroll, true);
  window.addEventListener('resize', onWindowBlurOrResize);
  window.addEventListener('blur', onWindowBlurOrResize);

  const teardown = () => {
    closeMenu();
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('pointerdown', onDocPointerDown, true);
    window.removeEventListener('keydown', onDocKeyDown, true);
    document.removeEventListener('scroll', onDocScroll, true);
    window.removeEventListener('resize', onWindowBlurOrResize);
    window.removeEventListener('blur', onWindowBlurOrResize);
    activeTeardown = null;
  };

  activeTeardown = teardown;
  return teardown;
}
