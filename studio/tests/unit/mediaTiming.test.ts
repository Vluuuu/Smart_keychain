import { describe, expect, it } from 'vitest';
import {
  GIF_FALLBACK_DELAY_MS,
  effectiveFps,
  normalizeGifDelayMs,
  planFps,
  quantizeDelaysToCs,
  totalDurationMs,
  trimTimeline,
} from '../../src/media/timing';

function constantFrames(count: number, delayMs: number): { delayMs: number }[] {
  return Array.from({ length: count }, () => ({ delayMs }));
}

function sum(values: readonly number[]): number {
  return values.reduce((acc, value) => acc + value, 0);
}

describe('normalizeGifDelayMs', () => {
  it('applies the browser 100 ms fallback for 0 and 1 centiseconds', () => {
    expect(normalizeGifDelayMs(0)).toBe(GIF_FALLBACK_DELAY_MS);
    expect(normalizeGifDelayMs(1)).toBe(100);
    expect(normalizeGifDelayMs(-3)).toBe(100);
    expect(normalizeGifDelayMs(Number.NaN)).toBe(100);
  });

  it('converts centiseconds to milliseconds', () => {
    expect(normalizeGifDelayMs(2)).toBe(20);
    expect(normalizeGifDelayMs(8)).toBe(80);
    expect(normalizeGifDelayMs(9)).toBe(90);
    expect(normalizeGifDelayMs(50)).toBe(500);
    expect(normalizeGifDelayMs(3.4)).toBe(30);
  });
});

describe('trimTimeline', () => {
  const frames = [{ delayMs: 100 }, { delayMs: 100 }, { delayMs: 100 }];

  it('keeps every frame when the trim window covers the whole clip', () => {
    const result = trimTimeline(frames, 0, null);
    expect(result.frames.map((frame) => frame.frameIndex)).toEqual([0, 1, 2]);
    expect(result.frames.map((frame) => frame.delayMs)).toEqual([100, 100, 100]);
    expect(result.durationMs).toBe(300);
    expect(result.trimmed).toBe(false);
  });

  it('clips frames that straddle a boundary proportionally', () => {
    const result = trimTimeline(frames, 50, 250);
    expect(result.frames).toEqual([
      { frameIndex: 0, delayMs: 50, startMs: 0 },
      { frameIndex: 1, delayMs: 100, startMs: 50 },
      { frameIndex: 2, delayMs: 50, startMs: 150 },
    ]);
    expect(result.durationMs).toBe(200);
    expect(result.startMs).toBe(50);
    expect(result.endMs).toBe(250);
    expect(result.trimmed).toBe(true);
  });

  it('skips frames completely outside the window', () => {
    const result = trimTimeline(frames, 100, 200);
    expect(result.frames).toEqual([{ frameIndex: 1, delayMs: 100, startMs: 0 }]);
    expect(result.durationMs).toBe(100);
  });

  it('clamps trim bounds to the clip duration', () => {
    const result = trimTimeline(frames, -50, 9999);
    expect(result.startMs).toBe(0);
    expect(result.endMs).toBe(300);
    expect(result.durationMs).toBe(300);
    expect(result.trimmed).toBe(false);
  });

  it('rejects empty or invalid windows', () => {
    expect(() => trimTimeline(frames, 100, 100)).toThrow(/empty/i);
    expect(() => trimTimeline(frames, 200, 100)).toThrow(/empty/i);
    expect(() => trimTimeline([], 0, null)).toThrow(/no frames/i);
    expect(() => trimTimeline([{ delayMs: 0 }], 0, null)).toThrow(/no frames/i);
  });

  it('throws when the window does not overlap any frame', () => {
    expect(() => trimTimeline([{ delayMs: 100 }], 150, 200)).toThrow(/empty|overlap/i);
  });
});

describe('quantizeDelaysToCs', () => {
  it('returns an empty list for an empty input', () => {
    expect(quantizeDelaysToCs([])).toEqual([]);
  });

  it('enforces the 20 ms minimum for a single frame', () => {
    expect(quantizeDelaysToCs([10])).toEqual([20]);
    expect(quantizeDelaysToCs([83])).toEqual([80]);
  });

  it('keeps the cumulative total within 5 ms for multi-frame clips', () => {
    const input = [33, 33, 34, 33, 33, 34];
    const output = quantizeDelaysToCs(input);
    expect(output.every((delay) => delay >= 20 && delay % 10 === 0)).toBe(true);
    expect(Math.abs(sum(output) - sum(input))).toBeLessThanOrEqual(5);
  });

  it('keeps the total within 5 ms for variable timing', () => {
    const input = [80, 80, 90, 80, 80, 90];
    const output = quantizeDelaysToCs(input);
    expect(output).toEqual([80, 80, 90, 80, 80, 90]);
  });

  it('never emits a frame below 20 ms even when frames are tiny', () => {
    const output = quantizeDelaysToCs([5, 5, 5, 5]);
    expect(output).toEqual([20, 20, 20, 20]);
  });
});

describe('planFps', () => {
  it('keeps original timing when targetFps is 0', () => {
    const frames = [{ delayMs: 80 }, { delayMs: 80 }, { delayMs: 90 }];
    const plan = planFps(frames, 0);
    expect(plan.sourceIndices).toEqual([0, 1, 2]);
    expect(plan.delaysMs).toEqual([80, 80, 90]);
    expect(plan.durationMs).toBe(250);
    expect(plan.reduced).toBe(false);
  });

  it('never duplicates frames when the source already runs below the target', () => {
    const frames = constantFrames(12, 83);
    const plan = planFps(frames, 20);
    expect(plan.sourceIndices).toHaveLength(12);
    expect(plan.reduced).toBe(false);
    expect(plan.sourceIndices).toEqual([...Array(12).keys()]);
  });

  it('reduces 30 FPS source to 10 FPS while preserving duration', () => {
    const frames = constantFrames(60, 33.333);
    const total = totalDurationMs(frames);
    const plan = planFps(frames, 10);
    expect(plan.sourceIndices).toHaveLength(20);
    expect(plan.reduced).toBe(true);
    expect(Math.abs(plan.durationMs - total)).toBeLessThanOrEqual(10);
    expect(plan.effectiveFps).toBeGreaterThan(9.5);
    expect(plan.effectiveFps).toBeLessThan(10.5);
    expect(plan.sourceIndices[0]).toBe(0);
  });

  it('reduces 48 frames over 3 s to 12 FPS with 36 frames and 3000 ms', () => {
    const frames = constantFrames(48, 62.5);
    const plan = planFps(frames, 12);
    expect(plan.sourceIndices).toHaveLength(36);
    expect(plan.durationMs).toBe(3000);
    expect(plan.reduced).toBe(true);
  });

  it('preserves variable-duration totals when dropping frames', () => {
    const frames = [{ delayMs: 250 }, { delayMs: 50 }, { delayMs: 300 }, { delayMs: 400 }];
    const total = totalDurationMs(frames);
    const plan = planFps(frames, 5);
    expect(Math.abs(plan.durationMs - total)).toBeLessThanOrEqual(10);
    expect(plan.delaysMs.every((delay) => delay >= 20 && delay % 10 === 0)).toBe(true);
    expect(plan.sourceIndices.length).toBeGreaterThanOrEqual(1);
  });

  it('returns a single frame untouched for single-frame clips', () => {
    const plan = planFps([{ delayMs: 120 }], 5);
    expect(plan.sourceIndices).toEqual([0]);
    expect(plan.delaysMs).toEqual([120]);
    expect(plan.reduced).toBe(false);
  });

  it('rejects an empty animation', () => {
    expect(() => planFps([], 10)).toThrow(/empty/i);
  });
});

describe('effectiveFps', () => {
  it('computes frames per second from frame count and duration', () => {
    expect(effectiveFps(36, 3000)).toBeCloseTo(12, 5);
    expect(effectiveFps(10, 0)).toBe(0);
  });
});
