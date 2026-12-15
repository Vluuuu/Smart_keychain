import { GifReader } from 'omggif';
import { describe, expect, it } from 'vitest';
import { MAX_DECODED_MEMORY_BYTES, OUTPUT_FRAME_BYTES } from '../../src/domain/constants';
import { buildGifLadder, optimizeMedia, photoQualityLadder, sameGifParams } from '../../src/media/engine';
import { decodeAndTransformGif, estimateGifMemoryBytes, readGifStructure } from '../../src/media/gifCodec';
import { createGifJob, createPhotoJob, defaultGifSettings, defaultPhotoSettings } from '../../src/media/jobs';
import { encodeGifFrames, type GifEncodeFrame } from '../../src/media/palette';
import {
  MediaEngineCancelledError,
  MediaEngineError,
  type GifPaletteSize,
  type MediaSourceInfo,
} from '../../src/media/types';
import { DEFAULT_EDIT_TRANSFORM } from '../../src/domain/imageOps';

function u16(value: number): number[] {
  return [value & 0xff, (value >> 8) & 0xff];
}

interface TinyGifOptions {
  width: number;
  height: number;
  frames: number;
  delayCs?: number;
  loopCount?: number | null;
  disposal?: number;
  frameX?: number;
  frameY?: number;
}

/** Build a structurally valid GIF with 1×1 frames (tiny bytes, arbitrary canvas). */
function buildTinyGif(options: TinyGifOptions): Uint8Array {
  const {
    width,
    height,
    frames,
    delayCs = 2,
    loopCount = 0,
    disposal = 0,
    frameX = 0,
    frameY = 0,
  } = options;
  const bytes: number[] = [
    ...Array.from('GIF89a', (char) => char.charCodeAt(0)),
    ...u16(width),
    ...u16(height),
    0x80,
    0,
    0,
    0,
    0,
    0,
    255,
    255,
    255,
  ];
  if (loopCount !== null) {
    bytes.push(
      0x21,
      0xff,
      0x0b,
      ...Array.from('NETSCAPE2.0', (char) => char.charCodeAt(0)),
      0x03,
      0x01,
      ...u16(loopCount),
      0x00,
    );
  }
  for (let i = 0; i < frames; i += 1) {
    bytes.push(0x21, 0xf9, 0x04, (disposal << 2) & 0xff, ...u16(delayCs), 0, 0);
    bytes.push(0x2c, ...u16(frameX), ...u16(frameY), ...u16(1), ...u16(1), 0);
    bytes.push(0x02, 0x02, 0x44, 0x01, 0x00);
  }
  bytes.push(0x3b);
  return new Uint8Array(bytes);
}

function makeFrame(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number, number],
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixel(x, y);
      const offset = (y * width + x) * 4;
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      data[offset + 3] = a;
    }
  }
  return data;
}

function decodePixel(bytes: Uint8Array, frameIndex: number, x: number, y: number): number[] {
  const reader = new GifReader(bytes);
  const rgba = new Uint8ClampedArray(reader.width * reader.height * 4);
  for (let i = 0; i <= frameIndex; i += 1) {
    reader.decodeAndBlitFrameRGBA(i, rgba);
  }
  const offset = (y * reader.width + x) * 4;
  return [rgba[offset] as number, rgba[offset + 1] as number, rgba[offset + 2] as number, rgba[offset + 3] as number];
}

describe('photoQualityLadder', () => {
  it('steps down from the preset quality to 0.4', () => {
    expect(photoQualityLadder(0.92)).toEqual([0.92, 0.84, 0.76, 0.68, 0.6, 0.52, 0.44, 0.4]);
  });

  it('starts at the requested quality and ends at 0.4', () => {
    const ladder = photoQualityLadder(0.5);
    expect(ladder[0]).toBe(0.5);
    expect(ladder[ladder.length - 1]).toBe(0.4);
    for (let i = 1; i < ladder.length; i += 1) {
      expect(ladder[i] as number).toBeLessThan(ladder[i - 1] as number);
    }
  });

  it('clamps out-of-range input and never repeats 0.4', () => {
    expect(photoQualityLadder(1)[0]).toBe(1);
    expect(photoQualityLadder(0.1)).toEqual([0.4]);
    const ladder = photoQualityLadder(0.42);
    expect(ladder).toEqual([0.42, 0.4]);
  });
});

describe('buildGifLadder', () => {
  it('drops dither and per-frame palettes before reducing palette and FPS', () => {
    const base = { paletteSize: 256 as GifPaletteSize, dither: true, paletteMode: 'per-frame' as const, targetFps: 0 as const };
    const ladder = buildGifLadder(base, 12);
    expect(sameGifParams(ladder[0]!, base)).toBe(true);
    expect(ladder[1]).toMatchObject({ paletteSize: 256, dither: false, paletteMode: 'per-frame', targetFps: 0 });
    expect(ladder[2]).toMatchObject({ paletteSize: 256, dither: false, paletteMode: 'global', targetFps: 0 });
    expect(ladder[3]).toMatchObject({ paletteSize: 128, paletteMode: 'global', targetFps: 0 });
    expect(ladder.map((entry) => entry.paletteSize)).toEqual([256, 256, 256, 128, 64, 32, 16, 16, 16]);
    expect(ladder.map((entry) => entry.targetFps)).toEqual([0, 0, 0, 0, 0, 0, 0, 10, 5]);
    expect(ladder[ladder.length - 1]?.targetFps).toBe(5);
  });

  it('never includes duplicate parameter sets', () => {
    const base = { paletteSize: 64 as GifPaletteSize, dither: false, paletteMode: 'global' as const, targetFps: 12 as const };
    const ladder = buildGifLadder(base, 12);
    for (let i = 0; i < ladder.length; i += 1) {
      for (let j = i + 1; j < ladder.length; j += 1) {
        expect(sameGifParams(ladder[i]!, ladder[j]!)).toBe(false);
      }
    }
    expect(ladder.map((entry) => `${entry.paletteSize}/${entry.targetFps}`)).toEqual([
      '64/12',
      '32/12',
      '16/12',
      '16/10',
      '16/5',
    ]);
  });

  it('does not raise the FPS or duplicate a manually chosen low rate', () => {
    const base = { paletteSize: 128 as GifPaletteSize, dither: false, paletteMode: 'per-frame' as const, targetFps: 5 as const };
    const ladder = buildGifLadder(base, 30);
    expect(ladder.every((entry) => entry.targetFps <= 5)).toBe(true);
    expect(ladder.some((entry) => entry.targetFps === 5)).toBe(true);
  });
});

describe('encodeGifFrames + readGifStructure round-trip', () => {
  const width = 8;
  const height = 8;
  const red = makeFrame(width, height, () => [230, 20, 20, 255]);
  const green = makeFrame(width, height, () => [20, 220, 30, 255]);
  const blue = makeFrame(width, height, () => [30, 40, 230, 255]);
  const frames: GifEncodeFrame[] = [
    { data: red, delayMs: 80 },
    { data: green, delayMs: 80 },
    { data: blue, delayMs: 90 },
  ];

  it('writes real frames, delays, loop count and palette disposal', () => {
    const output = encodeGifFrames(frames, width, height, {
      paletteSize: 16,
      dither: false,
      paletteMode: 'global',
      loopCount: 0,
      preserveTransparency: false,
    });
    expect(output.hasTransparency).toBe(false);
    expect(output.paletteCount).toBeLessThanOrEqual(16);
    const structure = readGifStructure(output.bytes);
    expect(structure.width).toBe(8);
    expect(structure.height).toBe(8);
    expect(structure.frameCount).toBe(3);
    expect(structure.loopCount).toBe(0);
    expect(structure.frames.map((frame) => frame.delayMs)).toEqual([80, 80, 90]);
    expect(structure.frames.every((frame) => frame.disposal === 1)).toBe(true);
    expect(structure.durationMs).toBe(250);

    const [r, g, b] = decodePixel(output.bytes, 2, 4, 4);
    expect(r).toBeLessThan(80);
    expect(g).toBeLessThan(80);
    expect(b).toBeGreaterThan(180);
  });

  it('supports play-once (no loop extension) and finite repeat counts', () => {
    const once = encodeGifFrames(frames.slice(0, 1), width, height, {
      paletteSize: 8,
      dither: false,
      paletteMode: 'global',
      loopCount: null,
      preserveTransparency: false,
    });
    expect(readGifStructure(once.bytes).loopCount).toBeNull();

    const thrice = encodeGifFrames(frames.slice(0, 2), width, height, {
      paletteSize: 8,
      dither: false,
      paletteMode: 'per-frame',
      loopCount: 3,
      preserveTransparency: false,
    });
    expect(readGifStructure(thrice.bytes).loopCount).toBe(3);
  });

  it('preserves 1-bit transparency with disposal 2 and a transparent index', () => {
    const transparent = makeFrame(width, height, (x, y) =>
      x === 0 && y === 0 ? [0, 0, 0, 0] : [240, 240, 240, 255],
    );
    const output = encodeGifFrames(
      [
        { data: transparent, delayMs: 100 },
        { data: red, delayMs: 100 },
      ],
      width,
      height,
      {
        paletteSize: 16,
        dither: false,
        paletteMode: 'per-frame',
        loopCount: 0,
        preserveTransparency: true,
      },
    );
    expect(output.hasTransparency).toBe(true);
    expect(output.paletteCount).toBeLessThanOrEqual(16);
    const structure = readGifStructure(output.bytes);
    expect(structure.frames.map((frame) => frame.disposal)).toEqual([2, 2]);
    const reader = new GifReader(output.bytes);
    expect(reader.frameInfo(0).transparent_index).not.toBeNull();
    const corner = decodePixel(output.bytes, 0, 0, 0);
    expect(corner[3]).toBe(0);
    const center = decodePixel(output.bytes, 0, 4, 4);
    expect(center[3]).toBe(255);
    expect(center[0]).toBeGreaterThan(200);
  });

  it('flattens transparency when preserveTransparency is false', () => {
    const transparent = makeFrame(width, height, (x, y) =>
      x === 0 && y === 0 ? [0, 0, 0, 0] : [200, 200, 200, 255],
    );
    const output = encodeGifFrames([{ data: transparent, delayMs: 100 }], width, height, {
      paletteSize: 16,
      dither: false,
      paletteMode: 'per-frame',
      loopCount: 0,
      preserveTransparency: false,
    });
    expect(output.hasTransparency).toBe(false);
    expect(new GifReader(output.bytes).frameInfo(0).transparent_index).toBeNull();
  });

  it('dithers within the palette limit and reports progress per frame', () => {
    const gradient = makeFrame(width, height, (x, y) => [x * 32, y * 32, 128, 255]);
    let calls = 0;
    const output = encodeGifFrames(
      [
        { data: gradient, delayMs: 50 },
        { data: gradient, delayMs: 50 },
      ],
      width,
      height,
      {
        paletteSize: 16,
        dither: true,
        paletteMode: 'per-frame',
        loopCount: 0,
        preserveTransparency: false,
        onProgress: () => {
          calls += 1;
        },
      },
    );
    expect(calls).toBe(2);
    expect(output.paletteCount).toBeLessThanOrEqual(16);
    expect(readGifStructure(output.bytes).frameCount).toBe(2);
  });

  it('stops immediately when cancelled', () => {
    expect(() =>
      encodeGifFrames(frames, width, height, {
        paletteSize: 16,
        dither: false,
        paletteMode: 'global',
        loopCount: 0,
        preserveTransparency: false,
        isCancelled: () => true,
      }),
    ).toThrow(MediaEngineCancelledError);
  });

  it('rejects an empty frame list', () => {
    expect(() =>
      encodeGifFrames([], width, height, {
        paletteSize: 16,
        dither: false,
        paletteMode: 'global',
        loopCount: 0,
        preserveTransparency: false,
      }),
    ).toThrow(/without frames/i);
  });
});

describe('readGifStructure validation', () => {
  it('reads normalised timing from tiny raw GIFs', () => {
    const structure = readGifStructure(buildTinyGif({ width: 64, height: 48, frames: 2, delayCs: 1 }));
    expect(structure.frameCount).toBe(2);
    expect(structure.frames[0]?.delayMs).toBe(100);
    expect(structure.durationMs).toBe(200);
  });

  it('rejects corrupt data with a typed error', () => {
    expect(() => readGifStructure(new Uint8Array([1, 2, 3, 4]))).toThrow(MediaEngineError);
    try {
      readGifStructure(new Uint8Array([1, 2, 3, 4]));
    } catch (error) {
      expect((error as MediaEngineError).code).toBe('corrupt');
    }
    const truncated = buildTinyGif({ width: 8, height: 8, frames: 2 }).slice(0, 24);
    expect(() => readGifStructure(truncated)).toThrow(MediaEngineError);
  });

  it('rejects frames outside the logical screen', () => {
    try {
      readGifStructure(buildTinyGif({ width: 8, height: 8, frames: 1, frameX: 8 }));
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(MediaEngineError);
      expect((error as MediaEngineError).code).toBe('corrupt');
    }
  });

  it('rejects GIFs above the frame limit', () => {
    const huge = buildTinyGif({ width: 8, height: 8, frames: 1201 });
    try {
      readGifStructure(huge);
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(MediaEngineError);
      expect((error as MediaEngineError).code).toBe('too_large');
    }
  });
});

describe('decodeAndTransformGif guardrails', () => {
  it('estimates memory from source frames plus output frames', () => {
    expect(estimateGifMemoryBytes(240, 240, 10)).toBe(240 * 240 * 4 * 2 + 10 * OUTPUT_FRAME_BYTES);
  });

  it('refuses jobs whose decoded memory exceeds the limit before allocating surfaces', () => {
    const large = buildTinyGif({ width: 4096, height: 4096, frames: 875 });
    expect(estimateGifMemoryBytes(4096, 4096, 875)).toBeGreaterThan(MAX_DECODED_MEMORY_BYTES);
    try {
      decodeAndTransformGif({
        bytes: large,
        transform: DEFAULT_EDIT_TRANSFORM,
        resample: 'smooth',
        background: null,
        trimStartMs: 0,
        trimEndMs: null,
      });
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(MediaEngineError);
      expect((error as MediaEngineError).code).toBe('memory');
      expect((error as MediaEngineError).message).toMatch(/MB/);
    }
  });

  it('propagates trim errors for empty windows', () => {
    const small = buildTinyGif({ width: 8, height: 8, frames: 1, delayCs: 10 });
    expect(() =>
      decodeAndTransformGif({
        bytes: small,
        transform: DEFAULT_EDIT_TRANSFORM,
        resample: 'smooth',
        background: null,
        trimStartMs: 500,
        trimEndMs: 600,
      }),
    ).toThrow(/empty|overlap/i);
  });
});

describe('optimizeMedia pass-through', () => {
  it('preserves compliant photo bytes byte-for-byte', async () => {
    const bytes = new Uint8Array(1024).fill(7);
    const source: MediaSourceInfo = {
      kind: 'jpeg',
      name: 'Ready',
      size: bytes.length,
      width: 240,
      height: 240,
    };
    const job = createPhotoJob({
      bytes,
      source,
      preset: 'balanced',
      autoTune: true,
      preserveOriginal: true,
      settings: defaultPhotoSettings(source, 'balanced'),
    });
    const result = await optimizeMedia(job);
    expect(result.passthrough).toBe(true);
    expect(result.bytes).toEqual(bytes);
    expect(result.size).toBe(1024);
    expect(result.compressionRatio).toBe(0);
    expect(result.targetMet).toBe(true);
    expect(result.width).toBe(240);
    expect(result.height).toBe(240);
    expect(result.tradeoffs[0]).toMatch(/original bytes preserved/i);
  });

  it('preserves compliant GIF bytes and reports its timing', async () => {
    const bytes = new Uint8Array(2048).fill(3);
    const source: MediaSourceInfo = {
      kind: 'gif',
      name: 'Emerald',
      size: bytes.length,
      width: 240,
      height: 240,
      gif: { frameCount: 48, durationMs: 3000, loopCount: 0 },
    };
    const job = createGifJob({
      bytes,
      source,
      preset: 'high',
      autoTune: true,
      preserveOriginal: true,
      settings: defaultGifSettings('high'),
    });
    const result = await optimizeMedia(job);
    expect(result.passthrough).toBe(true);
    expect(result.bytes).toEqual(bytes);
    expect(result.gif).toMatchObject({ frameCount: 48, durationMs: 3000, loopCount: 0, trimmed: false });
    expect(result.gif?.effectiveFps).toBeCloseTo(16, 1);
    expect(result.effective.paletteSize).toBe(256);
  });

  it('re-encodes a compliant source when explicit edits change pixels or timing', async () => {
    // A real 2-frame 240×240 GIF so explicit edits reach the decoder instead of
    // taking the byte-for-byte pass-through branch (jsdom has no canvas, so the
    // decoder then rejects with a typed 'unsupported' error).
    const gifFrame = makeFrame(240, 240, () => [40, 200, 90, 255]);
    const gifBytes = encodeGifFrames(
      [
        { data: gifFrame, delayMs: 100 },
        { data: gifFrame, delayMs: 100 },
      ],
      240,
      240,
      {
        paletteSize: 16,
        dither: false,
        paletteMode: 'global',
        loopCount: 0,
        preserveTransparency: true,
      },
    ).bytes;
    const gifSource: MediaSourceInfo = {
      kind: 'gif',
      name: 'Emerald',
      size: gifBytes.length,
      width: 240,
      height: 240,
      gif: { frameCount: 2, durationMs: 200, loopCount: 0 },
    };
    const baseGif = {
      bytes: gifBytes,
      source: gifSource,
      preset: 'high' as const,
      autoTune: true,
      preserveOriginal: true,
    };

    // Trimming changes the timeline, so the original bytes cannot be reused.
    const trimmed = createGifJob({
      ...baseGif,
      settings: { ...defaultGifSettings('high'), trimStartMs: 50 },
    });
    await expect(optimizeMedia(trimmed)).rejects.toMatchObject({ code: 'unsupported' });

    // A frame-rate cap changes timing too.
    const capped = createGifJob({
      ...baseGif,
      settings: { ...defaultGifSettings('high'), targetFps: 12 },
    });
    await expect(optimizeMedia(capped)).rejects.toMatchObject({ code: 'unsupported' });

    // Rotation changes pixels even at 240 × 240.
    const pngBytes = new Uint8Array(1024).fill(5);
    const pngSource: MediaSourceInfo = {
      kind: 'png',
      name: 'Bloom',
      size: pngBytes.length,
      width: 240,
      height: 240,
    };
    const rotated = createPhotoJob({
      bytes: pngBytes,
      source: pngSource,
      preset: 'balanced',
      autoTune: true,
      preserveOriginal: true,
      settings: {
        ...defaultPhotoSettings(pngSource, 'balanced'),
        transform: { ...DEFAULT_EDIT_TRANSFORM, rotation: 90 },
      },
    });
    await expect(optimizeMedia(rotated)).rejects.toMatchObject({ code: 'unsupported' });

    // Flattening a PNG onto a background is an explicit edit as well.
    const flattened = createPhotoJob({
      bytes: pngBytes,
      source: pngSource,
      preset: 'balanced',
      autoTune: true,
      preserveOriginal: true,
      settings: { ...defaultPhotoSettings(pngSource, 'balanced'), keepTransparency: false },
    });
    await expect(optimizeMedia(flattened)).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('does not pass through when preservation is disabled or the source is too large', async () => {
    const bytes = new Uint8Array(600 * 1024);
    const source: MediaSourceInfo = {
      kind: 'jpeg',
      name: 'Big',
      size: bytes.length,
      width: 240,
      height: 240,
    };
    const job = createPhotoJob({
      bytes,
      source,
      preset: 'balanced',
      autoTune: true,
      preserveOriginal: true,
      settings: defaultPhotoSettings(source, 'balanced'),
      targetBytes: 512 * 1024,
    });
    // jsdom has no canvas implementation, so processing fails with a typed
    // 'unsupported' error rather than returning a pass-through result.
    await expect(optimizeMedia(job)).rejects.toMatchObject({ code: 'unsupported' });
  });
});
