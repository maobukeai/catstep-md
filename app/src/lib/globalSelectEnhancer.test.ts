import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeSelectMenuPosition,
  findTypeAheadMatch,
  shouldEnhanceSelect,
} from './globalSelectEnhancer';

describe('globalSelectEnhancer helpers', () => {
  it('detects eligible single-select controls and skips opt-out/multi/listbox selects', () => {
    assert.equal(shouldEnhanceSelect(null), false);
    assert.equal(shouldEnhanceSelect({ tagName: 'INPUT' } as unknown as EventTarget), false);
    assert.equal(
      shouldEnhanceSelect({ tagName: 'SELECT', disabled: false, multiple: false, size: 0 } as unknown as EventTarget),
      true,
    );
    assert.equal(
      shouldEnhanceSelect({ tagName: 'SELECT', disabled: true, multiple: false, size: 0 } as unknown as EventTarget),
      false,
    );
    assert.equal(
      shouldEnhanceSelect({ tagName: 'SELECT', disabled: false, multiple: true, size: 0 } as unknown as EventTarget),
      false,
    );
    assert.equal(
      shouldEnhanceSelect({ tagName: 'SELECT', disabled: false, multiple: false, size: 4 } as unknown as EventTarget),
      false,
    );
    assert.equal(
      shouldEnhanceSelect({
        tagName: 'SELECT',
        disabled: false,
        multiple: false,
        size: 1,
        hasAttribute: () => false,
      } as unknown as EventTarget),
      true,
    );

    const optOutSelect = {
      tagName: 'SELECT',
      disabled: false,
      multiple: false,
      size: 0,
      hasAttribute: (name: string) => name === 'data-native-select',
    } as unknown as EventTarget;
    assert.equal(shouldEnhanceSelect(optOutSelect), false);
  });

  it('positions menu below trigger by default and clamps minimum width', () => {
    const pos = computeSelectMenuPosition(
      { left: 100, top: 80, right: 200, bottom: 110, width: 100, height: 30 },
      { width: 140, height: 220 },
      { width: 1280, height: 800 },
    );
    assert.equal(pos.placement, 'bottom');
    assert.equal(pos.top, 116); // 110 + 6
    assert.equal(pos.left, 100);
    assert.equal(pos.minWidth, 148);
    assert.equal(pos.maxHeight, 320);
  });

  it('flips menu above trigger near bottom edge and clamps right-edge horizontal overflow', () => {
    const pos = computeSelectMenuPosition(
      { left: 1180, top: 720, right: 1270, bottom: 750, width: 90, height: 30 },
      { width: 200, height: 260 },
      { width: 1280, height: 800 },
    );
    assert.equal(pos.placement, 'top');
    assert.equal(pos.top, 720 - 6 - 260);
    assert.equal(pos.left, 1280 - 200 - 8);
  });

  it('finds type-ahead matches preferring prefix match and skipping disabled items', () => {
    const entries = [
      { label: 'English', disabled: false },
      { label: 'Deutsch', disabled: true },
      { label: 'Dansk', disabled: false },
      { label: 'Nederlands', disabled: false },
    ];
    assert.equal(findTypeAheadMatch(entries, 'd', 0), 2);
    assert.equal(findTypeAheadMatch(entries, 'erl', 0), 3);
    assert.equal(findTypeAheadMatch(entries, 'zz', 0), -1);
  });
});
