import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  computeNewWindowDimensions,
  NEW_WINDOW_MIN_HEIGHT,
  NEW_WINDOW_MIN_WIDTH,
} from './new-window.ts';

test('computeNewWindowDimensions uses comfortable 1200x780 on 1080p displays', () => {
  assert.deepEqual(computeNewWindowDimensions(1920, 1080), {
    width: 1200,
    height: 780,
  });
  // 1080p with typical 40px taskbar
  assert.deepEqual(computeNewWindowDimensions(1920, 1040), {
    width: 1200,
    height: 780,
  });
});

test('computeNewWindowDimensions caps cleanly on 1440p and 4K displays', () => {
  assert.deepEqual(computeNewWindowDimensions(2560, 1440), {
    width: 1200,
    height: 780,
  });
  assert.deepEqual(computeNewWindowDimensions(3840, 2160), {
    width: 1200,
    height: 780,
  });
});

test('computeNewWindowDimensions adapts safely on laptops and small screens', () => {
  // 1366x768 laptop: 1366*0.78=1065, 768*0.80=614 -> clamped to preferred min 640 (<= 768)
  assert.deepEqual(computeNewWindowDimensions(1366, 768), {
    width: 1065,
    height: 640,
  });

  // Compact viewport (1024x680) fits inside screen and respects hard minimums
  const small = computeNewWindowDimensions(1024, 680);
  assert.deepEqual(small, { width: 960, height: 640 });
  assert.ok(small.width >= NEW_WINDOW_MIN_WIDTH && small.width <= 1024);
  assert.ok(small.height >= NEW_WINDOW_MIN_HEIGHT && small.height <= 680);

  // Very small viewport (800x520) clamps up to minWidth/minHeight
  assert.deepEqual(computeNewWindowDimensions(800, 520), {
    width: NEW_WINDOW_MIN_WIDTH,
    height: NEW_WINDOW_MIN_HEIGHT,
  });

  // Extreme viewport smaller than hard minimums still honors minWidth/minHeight
  assert.deepEqual(computeNewWindowDimensions(400, 300), {
    width: NEW_WINDOW_MIN_WIDTH,
    height: NEW_WINDOW_MIN_HEIGHT,
  });
});

test('computeNewWindowDimensions falls back safely when screen is missing or invalid', () => {
  const originalScreen = (globalThis as { screen?: Screen }).screen;
  try {
    delete (globalThis as { screen?: Screen }).screen;
    assert.deepEqual(computeNewWindowDimensions(), {
      width: 1200,
      height: 780,
    });
    assert.deepEqual(computeNewWindowDimensions(0, Number.NaN), {
      width: 1200,
      height: 780,
    });
    assert.deepEqual(computeNewWindowDimensions(-100, Number.POSITIVE_INFINITY), {
      width: 1200,
      height: 780,
    });

    // Uses global screen.availWidth / availHeight when arguments are omitted
    (globalThis as { screen?: Partial<Screen> }).screen = {
      availWidth: 1920,
      availHeight: 1040,
    };
    assert.deepEqual(computeNewWindowDimensions(), {
      width: 1200,
      height: 780,
    });
  } finally {
    if (originalScreen !== undefined) {
      (globalThis as { screen?: Screen }).screen = originalScreen;
    } else {
      delete (globalThis as { screen?: Screen }).screen;
    }
  }
});
