import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeGliderRect, normalizeJellyOptions } from './vJellyGlider';

describe('vJellyGlider geometry & option normalization', () => {
  it('normalizes string variant and default options cleanly', () => {
    const pill = normalizeJellyOptions('pill');
    assert.equal(pill.variant, 'pill');
    assert.equal(pill.dot, false);

    const row = normalizeJellyOptions('row');
    assert.equal(row.variant, 'row');
    assert.equal(row.dot, true);

    const custom = normalizeJellyOptions({
      variant: 'bar',
      insetX: 6,
      barHeight: 3,
    });
    assert.equal(custom.variant, 'bar');
    assert.equal(custom.insetX, 6);
    assert.equal(custom.barHeight, 3);
    assert.equal(custom.dot, false);
  });

  it('computes pill geometry compensating for border and scroll offsets', () => {
    const opts = normalizeJellyOptions('pill');
    const geom = computeGliderRect(
      { left: 150, top: 62, width: 64, height: 24 },
      { left: 100, top: 60, scrollLeft: 40, scrollTop: 0, clientLeft: 1, clientTop: 1 },
      opts,
    );
    assert.ok(geom);
    assert.equal(geom.x, 89); // 150 - 100 + 40 - 1
    assert.equal(geom.y, 1);  // 62 - 60 + 0 - 1
    assert.equal(geom.width, 64);
    assert.equal(geom.height, 24);
  });

  it('computes bar underline geometry at bottom edge of active tab', () => {
    const opts = normalizeJellyOptions({ variant: 'bar', insetX: 8, barHeight: 2 });
    const geom = computeGliderRect(
      { left: 210, top: 100, width: 80, height: 34 },
      { left: 100, top: 100, scrollLeft: 0, scrollTop: 0, clientLeft: 0, clientTop: 0 },
      opts,
    );
    assert.ok(geom);
    assert.equal(geom.x, 118); // 110 + 8
    assert.equal(geom.y, 32);  // 0 + 34 - 2
    assert.equal(geom.width, 64); // 80 - 16
    assert.equal(geom.height, 2);
  });

  it('computes row highlight and left dot center coordinates', () => {
    const opts = normalizeJellyOptions('row');
    const geom = computeGliderRect(
      { left: 108, top: 240, width: 180, height: 31 },
      { left: 100, top: 120, scrollLeft: 0, scrollTop: 20, clientLeft: 0, clientTop: 0 },
      opts,
    );
    assert.ok(geom);
    assert.equal(geom.x, 8);
    assert.equal(geom.y, 140); // 240 - 120 + 20
    assert.equal(geom.dotX, 11); // 8 + 3
    assert.equal(geom.dotY, 153); // 140 + (31 - 5) / 2
  });

  it('returns null when target element is hidden (zero dimension)', () => {
    const opts = normalizeJellyOptions('pill');
    assert.equal(
      computeGliderRect(
        { left: 0, top: 0, width: 0, height: 24 },
        { left: 0, top: 0, scrollLeft: 0, scrollTop: 0, clientLeft: 0, clientTop: 0 },
        opts,
      ),
      null,
    );
  });
});
