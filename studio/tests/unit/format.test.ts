import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatDuration,
  formatGifLoop,
  formatMegabytes,
  formatRotation,
  clamp,
  kindLabel,
  mediaShortMeta,
  mediaTechSummary,
  percent,
  pluralize,
} from '../../src/domain/format';
import type { MediaMetadata } from '../../src/domain/types';

const gifItem: MediaMetadata = {
  id: 'm1',
  name: 'Orbit Loop',
  fileName: 'orbit-loop.gif',
  kind: 'gif',
  mimeType: 'image/gif',
  size: 212 * 1024,
  width: 240,
  height: 240,
  createdAt: 0,
  updatedAt: 0,
  gif: { frameCount: 16, durationMs: 1440, loopCount: 0 },
};

const jpegItem: MediaMetadata = {
  id: 'm2',
  name: 'Dusk Ridge',
  fileName: 'dusk-ridge.jpg',
  kind: 'jpeg',
  mimeType: 'image/jpeg',
  size: 5900,
  width: 240,
  height: 240,
  createdAt: 0,
  updatedAt: 0,
};

describe('format helpers', () => {
  it('formats byte sizes compactly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(5900)).toBe('5.8 KB');
    expect(formatBytes(212 * 1024)).toBe('212 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.00 MB');
    expect(formatBytes(-1)).toBe('—');
    expect(formatBytes(Number.NaN)).toBe('—');
  });

  it('formats megabytes with two decimals', () => {
    expect(formatMegabytes(1024 * 1024)).toBe('1.00 MB');
    expect(formatMegabytes(512 * 1024)).toBe('0.50 MB');
    expect(formatMegabytes(-5)).toBe('—');
  });

  it('formats durations across units', () => {
    expect(formatDuration(0)).toBe('—');
    expect(formatDuration(-10)).toBe('—');
    expect(formatDuration(450)).toBe('450 ms');
    expect(formatDuration(1440)).toBe('1.4 s');
    expect(formatDuration(65_000)).toBe('1m 05s');
  });

  it('formats GIF loop semantics', () => {
    expect(formatGifLoop(null)).toBe('plays once');
    expect(formatGifLoop(0)).toBe('loops ∞');
    expect(formatGifLoop(3)).toBe('loops 3×');
  });

  it('clamps numbers and formats rotation', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-5, 0, 10)).toBe(0);
    expect(clamp(50, 0, 10)).toBe(10);
    expect(formatRotation(270)).toBe('270°');
  });

  it('pluralizes labels', () => {
    expect(pluralize(0, 'item')).toBe('0 items');
    expect(pluralize(1, 'item')).toBe('1 item');
    expect(pluralize(2, 'frame')).toBe('2 frames');
  });

  it('builds tech summaries for GIF and still images', () => {
    expect(kindLabel('gif')).toBe('GIF');
    expect(mediaTechSummary(gifItem)).toBe('GIF · 240 × 240 · 16 frames · 1.4 s · loops ∞ · 212 KB');
    expect(mediaTechSummary(jpegItem)).toBe('JPG · 240 × 240 · 5.8 KB');
    expect(mediaShortMeta(gifItem)).toBe('240×240 · 1.4 s · 212 KB');
    expect(mediaShortMeta(jpegItem)).toBe('240×240 · 5.8 KB');
  });

  it('computes bounded percentages', () => {
    expect(percent(0, 0)).toBe(0);
    expect(percent(50, 200)).toBe(25);
    expect(percent(300, 200)).toBe(100);
  });
});
