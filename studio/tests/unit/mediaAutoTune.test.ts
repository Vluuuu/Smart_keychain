import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as GifCodecModule from '../../src/media/gifCodec';
import { readGifStructure, type DecodedGifClip, type TransformedGifFrame } from '../../src/media/gifCodec';

const decodeMock = vi.hoisted(() => vi.fn<() => DecodedGifClip>());

vi.mock('../../src/media/gifCodec', async (importOriginal) => {
  const actual = await importOriginal<typeof GifCodecModule>();
  return { ...actual, decodeAndTransformGif: decodeMock };
});

const { optimizeMedia } = await import('../../src/media/engine');
const { createGifJob, defaultGifSettings } = await import('../../src/media/jobs');
const { referenceComposite, countTransparentPixels } = await import('../helpers/gifReference');

const WIDTH = 240;
const HEIGHT = 240;
const FRAME_COUNT = 16;
const FRAME_DELAY_MS = 80;

/** Deterministic 256-colour noise: high entropy, fast to quantise (≤256 unique colours). */
function noisyFrames(count: number): TransformedGifFrame[] {
  const palette = Array.from({ length: 256 }, (_, i) => [
    (i * 73 + 40) & 0xff,
    (i * 151 + 90) & 0xff,
    (i * 199 + 17) & 0xff,
  ]);
  const frames: TransformedGifFrame[] = [];
  let seed = 0x1234abcd;
  const next = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  for (let f = 0; f < count; f += 1) {
    const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
    for (let p = 0; p < WIDTH * HEIGHT; p += 1) {
      const entry = palette[next() & 0xff] as number[];
      const offset = p * 4;
      data[offset] = entry[0] as number;
      data[offset + 1] = entry[1] as number;
      data[offset + 2] = entry[2] as number;
      data[offset + 3] = 255;
    }
    frames.push({ data, delayMs: FRAME_DELAY_MS });
  }
  return frames;
}

function fakeClip(frames: TransformedGifFrame[]): DecodedGifClip {
  const durationMs = frames.reduce((sum, frame) => sum + frame.delayMs, 0);
  return {
    width: WIDTH,
    height: HEIGHT,
    frames,
    loopCount: 0,
    sourceWidth: WIDTH,
    sourceHeight: HEIGHT,
    sourceDurationMs: durationMs,
    trimmed: false,
    trimStartMs: 0,
    trimEndMs: durationMs,
    durationMs,
    effectiveFps: (frames.length * 1000) / durationMs,
  };
}

function gifJob(
  autoTune: boolean,
  targetBytes: number,
  preset: 'high' | 'balanced' | 'max-storage' = 'high',
  sourceSize = 942_591,
) {
  const bytes = new Uint8Array(64);
  const source = {
    kind: 'gif' as const,
    name: 'noisy-synthetic.gif',
    size: sourceSize,
    width: WIDTH,
    height: HEIGHT,
    gif: { frameCount: FRAME_COUNT, durationMs: FRAME_COUNT * FRAME_DELAY_MS, loopCount: 0 },
  };
  return createGifJob({
    bytes,
    source,
    preset,
    autoTune,
    preserveOriginal: true,
    settings: defaultGifSettings(preset),
    targetBytes,
  });
}

describe('GIF auto-tune ladder and unreachable reporting (M2.1)', () => {
  beforeEach(() => {
    decodeMock.mockReset();
    decodeMock.mockImplementation(() => fakeClip(noisyFrames(FRAME_COUNT)));
  });

  it('walks the quality ladder, reports every trade-off and lands under 512 KB', async () => {
    const result = await optimizeMedia(gifJob(true, 512 * 1024));

    expect(result.passthrough).toBe(false);
    expect(result.targetMet).toBe(true);
    expect(result.size).toBeLessThanOrEqual(512 * 1024);
    expect(result.attempts).toBeGreaterThan(1);
    expect(result.message).toBeUndefined();
    expect(result.tradeoffs).toEqual([
      'Palette reduced 256 → 16 colours.',
      'Switched from per-frame palettes to one shared global palette.',
      'Dithering disabled to save space.',
      'Frame rate reduced original 12.5 FPS → 10 FPS (total duration preserved).',
    ]);
    expect(result.effective).toMatchObject({
      paletteSize: 16,
      paletteMode: 'global',
      dither: false,
      targetFps: 10,
      preserveTransparency: true,
    });
    expect(result.gif).toMatchObject({
      frameCount: 13,
      durationMs: 1280,
      loopCount: 0,
      trimmed: false,
    });
    expect(result.gif?.effectiveFps).toBeCloseTo(10.156, 3);

    // The real encoded bytes are a valid opaque GIF of the reported shape.
    const structure = readGifStructure(result.bytes);
    expect(structure.width).toBe(240);
    expect(structure.height).toBe(240);
    expect(structure.frameCount).toBe(13);
    expect(structure.durationMs).toBe(1280);
    expect(structure.loopCount).toBe(0);
    const decoded = referenceComposite(result.bytes);
    expect(decoded.frames).toHaveLength(13);
    expect(decoded.frames.reduce((sum, frame) => sum + countTransparentPixels(frame.data), 0)).toBe(0);
  });

  it('reports the smallest attempt and an actionable message when a manual setting cannot reach the target', async () => {
    const result = await optimizeMedia(gifJob(false, 512 * 1024));

    expect(result.passthrough).toBe(false);
    expect(result.targetMet).toBe(false);
    expect(result.attempts).toBe(1);
    expect(result.size).toBeGreaterThan(512 * 1024);
    expect(result.tradeoffs).toEqual([]);
    expect(result.message).toContain('Could not reach 512 KB');
    expect(result.message).toContain('Trim the animation or reduce the frame rate manually.');
    expect(result.gif).toMatchObject({ frameCount: 16, durationMs: 1280 });
    expect(result.effective).toMatchObject({
      paletteSize: 256,
      paletteMode: 'per-frame',
      dither: true,
      targetFps: 0,
    });
  });

  it('reports no trade-offs when a manual setting already fits the target', async () => {
    const result = await optimizeMedia(gifJob(false, 2 * 1024 * 1024, 'max-storage', 2_500_000));

    expect(result.passthrough).toBe(false);
    expect(result.targetMet).toBe(true);
    expect(result.attempts).toBe(1);
    expect(result.tradeoffs).toEqual([]);
    expect(result.message).toBeUndefined();
    expect(result.size).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(result.gif).toMatchObject({ frameCount: 15, durationMs: 1280 });
    expect(result.effective).toMatchObject({ paletteSize: 64, paletteMode: 'global', targetFps: 12 });
  });
});
