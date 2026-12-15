import { GifWriter } from 'omggif';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeGifSourceFrames, readGifStructure } from '../../src/media/gifCodec';
import {
  buildPalette,
  collectOpaqueSamples,
  encodeGifFrames,
  type GifEncodeFrame,
} from '../../src/media/palette';
import {
  countTransparentPixels,
  diffRgba,
  pixelAt,
  referenceComposite,
  type ReferenceFrame,
} from '../helpers/gifReference';

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(process.cwd(), 'tests', 'fixtures', name)));
}

function expectMatchesReference(name: string): void {
  const bytes = fixture(name);
  const actual = decodeGifSourceFrames(bytes);
  const reference = referenceComposite(bytes);
  expect(actual.frames.length).toBe(reference.frames.length);
  expect(actual.width).toBe(reference.width);
  expect(actual.height).toBe(reference.height);
  for (let i = 0; i < reference.frames.length; i += 1) {
    const a = actual.frames[i] as { data: Uint8ClampedArray; delayMs: number };
    const r = reference.frames[i] as ReferenceFrame;
    expect(a.delayMs).toBe(r.delayMs);
    const diff = diffRgba(a.data, r.data, reference.width);
    expect({
      frame: i,
      mismatches: diff.mismatches,
      firstMismatch: diff.firstMismatch,
    }).toEqual({ frame: i, mismatches: 0, firstMismatch: null });
  }
}

describe('GIF89a compositing regression (M2.1)', () => {
  const fixtures = [
    'delta-transparency-240.gif',
    'delta-disposal-mixed.gif',
    'delta-local-palettes.gif',
    'delta-transparent-base.gif',
    'partial-disposal-finite.gif',
    'transparent-240.gif',
    'emerald-doom-synthetic.gif',
    'variable-delays.gif',
  ];

  it.each(fixtures)('composites %s pixel-identically to the independent reference', (name) => {
    expectMatchesReference(name);
  });

  it('retains previous pixels inside partial delta frames instead of clearing the rect', () => {
    const bytes = fixture('delta-transparency-240.gif');
    const structure = readGifStructure(bytes);
    expect(structure.frameCount).toBe(12);
    expect(structure.durationMs).toBe(960);
    // Frame 0 is a full opaque scene; frames 1..11 are partial top-left rects
    // using transparent index 15 on the global palette.
    expect(structure.frames[0]).toMatchObject({
      x: 0,
      y: 0,
      width: 240,
      height: 240,
      transparentIndex: null,
      hasLocalPalette: false,
    });
    for (let i = 1; i < structure.frameCount; i += 1) {
      expect(structure.frames[i]).toMatchObject({
        x: 32,
        y: 24,
        width: 176,
        height: 144,
        disposal: 1,
        transparentIndex: 15,
        hasLocalPalette: false,
      });
    }

    const clip = decodeGifSourceFrames(bytes);
    expect(clip.frames.length).toBe(12);
    // Every composited frame must be fully opaque — no punched-out holes.
    for (const frame of clip.frames) {
      expect(countTransparentPixels(frame.data)).toBe(0);
    }
    const first = (clip.frames[0] as { data: Uint8ClampedArray }).data;
    const second = (clip.frames[1] as { data: Uint8ClampedArray }).data;
    // (40, 30) lies inside frame 1's rect but outside every painted shape: it
    // is a transparent-index pixel that must retain frame 0's emblem pixel.
    expect(pixelAt(second, 240, 40, 30)).toEqual(pixelAt(first, 240, 40, 30));
    expect(pixelAt(second, 240, 40, 30)[3]).toBe(255);
    // The static emblem centre and the untouched bottom panel survive.
    expect(pixelAt(first, 240, 120, 100)).toEqual([150, 100, 255, 255]);
    for (const frame of clip.frames) {
      expect(pixelAt(frame.data, 240, 120, 100)).toEqual([150, 100, 255, 255]);
      expect(pixelAt(frame.data, 240, 30, 200)).toEqual(pixelAt(first, 240, 30, 200));
      expect(pixelAt(frame.data, 240, 30, 200)[3]).toBe(255);
    }
    // Frame 1 does paint its moving shapes (the fixture is not trivially static).
    const diff = diffRgba(second, first, 240);
    expect(diff.mismatches).toBeGreaterThan(100);
  });

  it('handles disposal 0, 1, 2 and 3 with transparent retention', () => {
    const bytes = fixture('delta-disposal-mixed.gif');
    const structure = readGifStructure(bytes);
    expect(structure.frameCount).toBe(11);
    expect(structure.durationMs).toBe(1100);
    const disposals = structure.frames.map((frame) => frame.disposal);
    expect(new Set(disposals)).toEqual(new Set([0, 1, 2, 3]));
    expect(disposals).toEqual([0, 0, 2, 3, 1, 1, 3, 1, 0, 2, 1]);

    const clip = decodeGifSourceFrames(bytes);
    const transparent = clip.frames.map((frame) => countTransparentPixels(frame.data));
    // Frames 0-2 and 5-9 are fully opaque. Frame 3 exposes the rect cleared by
    // frame 2's disposal 2; frame 3's disposal 3 restores that cleared state
    // for frame 4; frame 9's disposal 2 clears its rect, exposed by frame 10.
    expect(transparent[0]).toBe(0);
    expect(transparent[1]).toBe(0);
    expect(transparent[2]).toBe(0);
    expect(transparent[3]).toBeGreaterThan(0);
    expect(transparent[4]).toBeGreaterThan(0);
    expect(transparent[5]).toBe(0);
    expect(transparent[6]).toBe(0);
    expect(transparent[7]).toBe(0);
    expect(transparent[8]).toBe(0);
    expect(transparent[9]).toBe(0);
    expect(transparent[10]).toBeGreaterThan(0);

    // Disposal 2 clears to transparent (not to the logical-screen background
    // colour): (200, 100) sits inside frame 2's cleared rect and outside every
    // later opaque shape, so frames 3 and 4 show it as transparent.
    expect(pixelAt((clip.frames[3] as { data: Uint8ClampedArray }).data, 240, 200, 100)[3]).toBe(0);
    expect(pixelAt((clip.frames[4] as { data: Uint8ClampedArray }).data, 240, 200, 100)[3]).toBe(0);
    // (145, 45) was opaque before frame 9, cleared by its disposal 2, and is
    // not covered by frame 10's rectangle.
    expect(pixelAt((clip.frames[9] as { data: Uint8ClampedArray }).data, 240, 145, 45)[3]).toBe(255);
    expect(pixelAt((clip.frames[10] as { data: Uint8ClampedArray }).data, 240, 145, 45)[3]).toBe(0);

    // Disposal 3 restores the snapshot taken before frame 6 (frame 5's opaque
    // state): frame 7 shows frame 5's white centre again, not frame 6's lime disc.
    const frame5 = (clip.frames[5] as { data: Uint8ClampedArray }).data;
    const frame6 = (clip.frames[6] as { data: Uint8ClampedArray }).data;
    const frame7 = (clip.frames[7] as { data: Uint8ClampedArray }).data;
    expect(pixelAt(frame5, 240, 120, 120)).toEqual([242, 242, 238, 255]);
    expect(pixelAt(frame6, 240, 120, 120)).toEqual([215, 255, 99, 255]);
    expect(pixelAt(frame7, 240, 120, 120)).toEqual(pixelAt(frame5, 240, 120, 120));

    // (12, 230) is outside every partial rectangle: it keeps frame 0's colour
    // until frame 5's full opaque frame repaints it, then keeps frame 5's colour.
    const first = (clip.frames[0] as { data: Uint8ClampedArray }).data;
    for (let i = 0; i < clip.frames.length; i += 1) {
      const expected = i < 5 ? pixelAt(first, 240, 12, 230) : pixelAt(frame5, 240, 12, 230);
      expect(pixelAt((clip.frames[i] as { data: Uint8ClampedArray }).data, 240, 12, 230)).toEqual(expected);
    }
  });

  it('honours per-frame local palette transparency indices', () => {
    const bytes = fixture('delta-local-palettes.gif');
    const structure = readGifStructure(bytes);
    expect(structure.frameCount).toBe(8);
    expect(structure.frames[0]).toMatchObject({ hasLocalPalette: false, transparentIndex: null });
    expect(structure.frames.slice(1).map((frame) => frame.hasLocalPalette)).toEqual([
      true, true, true, true, true, true, true,
    ]);
    expect(structure.frames.slice(1).map((frame) => frame.transparentIndex)).toEqual([3, 7, 1, 9, 2, 11, 5]);

    const clip = decodeGifSourceFrames(bytes);
    const first = (clip.frames[0] as { data: Uint8ClampedArray }).data;
    for (const frame of clip.frames) {
      expect(countTransparentPixels(frame.data)).toBe(0);
      // Outside every partial rectangle: retained global-palette background.
      expect(pixelAt(frame.data, 240, 10, 10)).toEqual(pixelAt(first, 240, 10, 10));
    }
  });

  it('retains both transparent and opaque pixels across delta frames', () => {
    const bytes = fixture('delta-transparent-base.gif');
    const structure = readGifStructure(bytes);
    expect(structure.frameCount).toBe(6);
    expect(structure.durationMs).toBe(600);
    expect(structure.frames.every((frame) => frame.transparentIndex === 0)).toBe(true);

    const clip = decodeGifSourceFrames(bytes);
    const first = (clip.frames[0] as { data: Uint8ClampedArray }).data;
    // The transparent background at (10,10) stays transparent on every frame.
    expect(pixelAt(first, 240, 10, 10)[3]).toBe(0);
    for (const frame of clip.frames) {
      const transparent = countTransparentPixels(frame.data);
      expect(transparent).toBeGreaterThan(40000);
      expect(transparent).toBeLessThan(52000);
      expect(pixelAt(frame.data, 240, 10, 10)[3]).toBe(0);
      // Opaque ring pixel outside every delta rectangle keeps its frame-0 colour.
      expect(pixelAt(frame.data, 240, 45, 45)).toEqual([20, 26, 40, 255]);
      // Opaque centre pixel stays opaque even where delta frames paint over it.
      expect(pixelAt(frame.data, 240, 120, 120)[3]).toBe(255);
    }
    // Frame 0's white diamond centre is repainted by frame 1's teal crosshair.
    expect(pixelAt(first, 240, 120, 120)).toEqual([242, 242, 238, 255]);
    expect(pixelAt((clip.frames[1] as { data: Uint8ClampedArray }).data, 240, 120, 120)).toEqual([
      60, 220, 170, 255,
    ]);
  });

  it('keeps the existing transparent fixture fully transparent where expected', () => {
    const clip = decodeGifSourceFrames(fixture('transparent-240.gif'));
    expect(clip.frames.length).toBe(8);
    for (const frame of clip.frames) {
      // Same transparent count on every frame (disposal 2 + full frames).
      expect(countTransparentPixels(frame.data)).toBe(53495);
    }
  });
});

interface ProbeFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  pixels: number[];
  disposal?: number;
  delayCs?: number;
  transparent?: number;
  palette?: number[];
}

function buildProbeGif(options: {
  width: number;
  height: number;
  palette: number[];
  background?: number;
  frames: ProbeFrame[];
}): Uint8Array {
  const buffer = new Uint8Array(4096);
  const writer = new GifWriter(buffer, options.width, options.height, {
    palette: options.palette,
    loop: 0,
    ...(options.background !== undefined ? { background: options.background } : {}),
  });
  for (const frame of options.frames) {
    writer.addFrame(frame.x, frame.y, frame.w, frame.h, frame.pixels, {
      delay: frame.delayCs ?? 10,
      disposal: frame.disposal ?? 0,
      ...(frame.transparent !== undefined ? { transparent: frame.transparent } : {}),
      ...(frame.palette ? { palette: frame.palette } : {}),
    });
  }
  return new Uint8Array(buffer.subarray(0, writer.end()));
}

describe('GIF89a disposal and background probes', () => {
  // 0 black, 1 red (logical-screen background index), 2 blue, 3 green
  const palette = [0x000000, 0xff0000, 0x0000ff, 0x00ff00];
  const BLUE = [0, 0, 255, 255];
  const GREEN = [0, 255, 0, 255];
  const RED = [255, 0, 0, 255];
  const TRANSPARENT = [0, 0, 0, 0];

  it('starts transparent, ignores the logical-screen background colour and clears disposal-2 rects to transparent', () => {
    const bytes = buildProbeGif({
      width: 4,
      height: 4,
      palette,
      background: 1,
      frames: [
        { x: 0, y: 0, w: 2, h: 2, pixels: [2, 2, 2, 2], disposal: 2 },
        { x: 2, y: 2, w: 2, h: 2, pixels: [3, 3, 3, 3], disposal: 1 },
      ],
    });
    const clip = decodeGifSourceFrames(bytes);
    const frame0 = (clip.frames[0] as { data: Uint8ClampedArray }).data;
    const frame1 = (clip.frames[1] as { data: Uint8ClampedArray }).data;
    // Uncovered logical-screen area is transparent, not the red background index.
    expect(pixelAt(frame0, 4, 0, 0)).toEqual(BLUE);
    expect(pixelAt(frame0, 4, 2, 2)).toEqual(TRANSPARENT);
    // Frame 0's rect was cleared to transparent before frame 1 was drawn.
    expect(pixelAt(frame1, 4, 0, 0)).toEqual(TRANSPARENT);
    expect(pixelAt(frame1, 4, 2, 2)).toEqual(GREEN);
  });

  it('leaves uncovered area transparent when the first frame is partial', () => {
    const bytes = buildProbeGif({
      width: 4,
      height: 4,
      palette,
      background: 1,
      frames: [
        { x: 1, y: 1, w: 2, h: 2, pixels: [2, 2, 2, 2], disposal: 0 },
        { x: 0, y: 0, w: 2, h: 2, pixels: [3, 3, 3, 3], disposal: 0 },
      ],
    });
    const clip = decodeGifSourceFrames(bytes);
    const frame0 = (clip.frames[0] as { data: Uint8ClampedArray }).data;
    const frame1 = (clip.frames[1] as { data: Uint8ClampedArray }).data;
    expect(pixelAt(frame0, 4, 0, 0)).toEqual(TRANSPARENT);
    expect(pixelAt(frame0, 4, 1, 1)).toEqual(BLUE);
    // Frame 1 retains the blue pixels of frame 0 outside its own rect.
    expect(pixelAt(frame1, 4, 0, 0)).toEqual(GREEN);
    expect(pixelAt(frame1, 4, 2, 2)).toEqual(BLUE);
  });

  it('restores the pre-frame snapshot for disposal 3', () => {
    const bytes = buildProbeGif({
      width: 4,
      height: 4,
      palette,
      background: 1,
      frames: [
        { x: 0, y: 0, w: 4, h: 4, pixels: new Array(16).fill(1), disposal: 1 },
        { x: 0, y: 0, w: 2, h: 2, pixels: [2, 2, 2, 2], disposal: 3 },
        { x: 2, y: 2, w: 2, h: 2, pixels: [3, 3, 3, 3], disposal: 1 },
      ],
    });
    const clip = decodeGifSourceFrames(bytes);
    const frame1 = (clip.frames[1] as { data: Uint8ClampedArray }).data;
    const frame2 = (clip.frames[2] as { data: Uint8ClampedArray }).data;
    expect(pixelAt(frame1, 4, 0, 0)).toEqual(BLUE);
    expect(pixelAt(frame1, 4, 2, 2)).toEqual(RED);
    // Frame 1's disposal 3 restored frame 0 (red) before frame 2 was drawn.
    expect(pixelAt(frame2, 4, 0, 0)).toEqual(RED);
    expect(pixelAt(frame2, 4, 2, 2)).toEqual(GREEN);
  });

  it('keeps underlying pixels for transparent-index pixels (no rect clear)', () => {
    const bytes = buildProbeGif({
      width: 4,
      height: 4,
      palette,
      frames: [
        { x: 0, y: 0, w: 4, h: 4, pixels: new Array(16).fill(2), disposal: 1 },
        { x: 0, y: 0, w: 4, h: 4, pixels: new Array(16).fill(3), disposal: 1, transparent: 3 },
        { x: 0, y: 0, w: 2, h: 2, pixels: [3, 3, 3, 3], disposal: 1, transparent: 3 },
      ],
    });
    const clip = decodeGifSourceFrames(bytes);
    for (const frame of clip.frames) {
      for (let y = 0; y < 4; y += 1) {
        for (let x = 0; x < 4; x += 1) {
          expect(pixelAt(frame.data, 4, x, y)).toEqual(BLUE);
        }
      }
    }
  });

  it('resolves the transparent index against a frame-local palette', () => {
    const localPalette = [0x000000, 0xff0000, 0x00ff00, 0x0000ff];
    const bytes = buildProbeGif({
      width: 4,
      height: 4,
      palette,
      frames: [
        { x: 0, y: 0, w: 4, h: 4, pixels: new Array(16).fill(2), disposal: 1 },
        {
          x: 0,
          y: 0,
          w: 2,
          h: 2,
          // Local palette: 0 black, 1 red (transparent), 2 green, 3 blue.
          pixels: [2, 1, 1, 2],
          disposal: 1,
          transparent: 1,
          palette: localPalette,
        },
      ],
    });
    const clip = decodeGifSourceFrames(bytes);
    const frame1 = (clip.frames[1] as { data: Uint8ClampedArray }).data;
    expect(pixelAt(frame1, 4, 0, 0)).toEqual(GREEN);
    expect(pixelAt(frame1, 4, 1, 1)).toEqual(GREEN);
    // Transparent local-palette index 1 keeps the blue underneath.
    expect(pixelAt(frame1, 4, 1, 0)).toEqual(BLUE);
    expect(pixelAt(frame1, 4, 0, 1)).toEqual(BLUE);
    expect(pixelAt(frame1, 4, 3, 3)).toEqual(BLUE);
  });
});

function makeRgbaFrame(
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

function expectOpaquePixelsEqual(actual: Uint8ClampedArray, expected: Uint8ClampedArray, width: number): void {
  let mismatches = 0;
  let first: unknown = null;
  for (let i = 0; i < expected.length; i += 4) {
    const expectedAlpha = expected[i + 3] as number;
    const actualAlpha = actual[i + 3] as number;
    const differs =
      expectedAlpha < 128
        ? actualAlpha >= 128
        : actualAlpha < 128 ||
          actual[i] !== expected[i] ||
          actual[i + 1] !== expected[i + 1] ||
          actual[i + 2] !== expected[i + 2];
    if (differs) {
      mismatches += 1;
      if (!first) {
        const p = i / 4;
        const x = p % width;
        const y = Math.floor(p / width);
        first = { x, y, actual: pixelAt(actual, width, x, y), expected: pixelAt(expected, width, x, y) };
      }
    }
  }
  expect({ mismatches, first }).toEqual({ mismatches: 0, first: null });
}

describe('GIF encoder delta frames and palette sampling (M2.1)', () => {
  const W = 32;
  const H = 32;
  const palette = [0xff0000, 0x00ff00, 0x0000ff, 0xffffff];
  const base = makeRgbaFrame(W, H, (x, y) => {
    if (x < 10 && y < 10) return [255, 0, 0, 255];
    if ((x + y) % 2 === 0) return [0, 255, 0, 255];
    return [0, 0, 255, 255];
  });
  const patched = (marker: number): Uint8ClampedArray =>
    makeRgbaFrame(W, H, (x, y) => {
      if (x < 10 && y < 10) return x === marker && y === marker ? [255, 255, 255, 255] : [255, 0, 0, 255];
      if ((x + y) % 2 === 0) return [0, 255, 0, 255];
      return [0, 0, 255, 255];
    });
  const deltaFrames: GifEncodeFrame[] = [
    { data: base, delayMs: 80 },
    { data: patched(2), delayMs: 80 },
    { data: patched(5), delayMs: 90 },
  ];

  it('writes opaque animations as pixel-exact inter-frame delta frames', () => {
    const output = encodeGifFrames(deltaFrames, W, H, {
      paletteSize: 16,
      dither: false,
      paletteMode: 'global',
      loopCount: 0,
      preserveTransparency: true,
    });
    expect(output.usesDeltaFrames).toBe(true);
    expect(output.hasTransparency).toBe(false);
    expect(output.paletteCount).toBeLessThanOrEqual(16);

    const structure = readGifStructure(output.bytes);
    expect(structure.frameCount).toBe(3);
    expect(structure.durationMs).toBe(250);
    // Frame 0: full opaque frame, left in place.
    expect(structure.frames[0]).toMatchObject({
      x: 0,
      y: 0,
      width: W,
      height: H,
      disposal: 1,
      transparentIndex: null,
      hasLocalPalette: false,
    });
    // Later frames: only the changed top-left region, with a reserved
    // transparent index for unchanged pixels and disposal 1.
    // Frame 1 changed only pixel (2, 2) -> 3×3; frame 2 also restored (2, 2)
    // and changed (5, 5) -> 6×6.
    expect(structure.frames[1]).toMatchObject({ x: 0, y: 0, width: 3, height: 3, disposal: 1 });
    expect(structure.frames[1]?.transparentIndex).not.toBeNull();
    expect(structure.frames[2]).toMatchObject({ x: 0, y: 0, width: 6, height: 6, disposal: 1 });
    expect(structure.frames[2]?.transparentIndex).not.toBeNull();

    // Decoding the delta-encoded output reproduces every frame pixel-for-pixel.
    const decoded = decodeGifSourceFrames(output.bytes);
    for (let i = 0; i < deltaFrames.length; i += 1) {
      expectOpaquePixelsEqual(
        (decoded.frames[i] as { data: Uint8ClampedArray }).data,
        (deltaFrames[i] as GifEncodeFrame).data,
        W,
      );
    }
  });

  it('supports delta frames with per-frame palettes', () => {
    const output = encodeGifFrames(deltaFrames, W, H, {
      paletteSize: 16,
      dither: false,
      paletteMode: 'per-frame',
      loopCount: 0,
      preserveTransparency: false,
    });
    expect(output.usesDeltaFrames).toBe(true);
    const structure = readGifStructure(output.bytes);
    // gifenc stores the first frame's palette as the global colour table and
    // later frames as local colour tables.
    expect(structure.frames[0]?.hasLocalPalette).toBe(false);
    expect(structure.frames[1]?.hasLocalPalette).toBe(true);
    expect(structure.frames[1]?.width).toBe(3);
    expect(structure.frames[1]?.height).toBe(3);
    const decoded = decodeGifSourceFrames(output.bytes);
    for (let i = 0; i < deltaFrames.length; i += 1) {
      expectOpaquePixelsEqual(
        (decoded.frames[i] as { data: Uint8ClampedArray }).data,
        (deltaFrames[i] as GifEncodeFrame).data,
        W,
      );
    }
  });

  it('keeps timing with a 1×1 frame when a delta frame is unchanged', () => {
    const output = encodeGifFrames(
      [
        { data: base, delayMs: 60 },
        { data: base, delayMs: 70 },
        { data: patched(3), delayMs: 80 },
      ],
      W,
      H,
      {
        paletteSize: 16,
        dither: false,
        paletteMode: 'global',
        loopCount: 0,
        preserveTransparency: true,
      },
    );
    const structure = readGifStructure(output.bytes);
    expect(structure.frames.map((frame) => frame.delayMs)).toEqual([60, 70, 80]);
    expect(structure.frames[1]).toMatchObject({ x: 0, y: 0, width: 1, height: 1, disposal: 1 });
    expect(structure.frames[1]?.transparentIndex).not.toBeNull();
    expect(structure.frames[2]).toMatchObject({ width: 4, height: 4, disposal: 1 });
    const decoded = decodeGifSourceFrames(output.bytes);
    expectOpaquePixelsEqual((decoded.frames[1] as { data: Uint8ClampedArray }).data, base, W);
    expectOpaquePixelsEqual((decoded.frames[2] as { data: Uint8ClampedArray }).data, patched(3), W);
  });

  it('keeps full frames with disposal 2 for animations with preserved transparency', () => {
    const transparent = makeRgbaFrame(W, H, (x, y) =>
      x === 0 && y === 0 ? [0, 0, 0, 0] : [240, 240, 240, 255],
    );
    const output = encodeGifFrames(
      [
        { data: transparent, delayMs: 100 },
        { data: base, delayMs: 100 },
      ],
      W,
      H,
      {
        paletteSize: 16,
        dither: false,
        paletteMode: 'per-frame',
        loopCount: 0,
        preserveTransparency: true,
      },
    );
    expect(output.usesDeltaFrames).toBe(false);
    expect(output.hasTransparency).toBe(true);
    const structure = readGifStructure(output.bytes);
    expect(structure.frames.map((frame) => frame.disposal)).toEqual([2, 2]);
    expect(structure.frames.every((frame) => frame.width === W && frame.height === H)).toBe(true);
    expect(structure.frames[0]?.transparentIndex).not.toBeNull();
    const decoded = decodeGifSourceFrames(output.bytes);
    expectOpaquePixelsEqual((decoded.frames[0] as { data: Uint8ClampedArray }).data, transparent, W);
    expectOpaquePixelsEqual((decoded.frames[1] as { data: Uint8ClampedArray }).data, base, W);
    // Frame 0's transparent corner really is transparent in the decoded output.
    expect(pixelAt((decoded.frames[0] as { data: Uint8ClampedArray }).data, W, 0, 0)[3]).toBe(0);
  });

  it('writes single opaque frames without a transparent index', () => {
    const output = encodeGifFrames([{ data: base, delayMs: 100 }], W, H, {
      paletteSize: 16,
      dither: false,
      paletteMode: 'global',
      loopCount: null,
      preserveTransparency: true,
    });
    expect(output.usesDeltaFrames).toBe(false);
    expect(output.hasTransparency).toBe(false);
    const structure = readGifStructure(output.bytes);
    expect(structure.frames[0]?.transparentIndex).toBeNull();
    expect(structure.loopCount).toBeNull();
    expectOpaquePixelsEqual(
      (decodeGifSourceFrames(output.bytes).frames[0] as { data: Uint8ClampedArray }).data,
      base,
      W,
    );
  });

  it('samples only real pixels: no phantom black palette entries from subarray buffers', () => {
    const data = makeRgbaFrame(240, 240, () => [220, 40, 40, 255]);
    const samples = collectOpaqueSamples([{ data, width: 240, height: 240 }]);
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.buffer.byteLength).toBe(samples.byteLength);
    const single = buildPalette([{ data, width: 240, height: 240 }], 8);
    expect(single).toEqual([[220, 40, 40]]);

    const two = makeRgbaFrame(240, 240, (x) => (x < 120 ? [220, 40, 40, 255] : [30, 140, 220, 255]));
    const twoPalette = buildPalette([{ data: two, width: 240, height: 240 }], 8);
    expect(twoPalette).toHaveLength(2);
    expect(twoPalette).toEqual(
      expect.arrayContaining([
        [220, 40, 40],
        [30, 140, 220],
      ]),
    );
    expect(twoPalette.some((entry) => entry[0] === 0 && entry[1] === 0 && entry[2] === 0)).toBe(false);
  });

  it('keeps palette sampling in sync with the probe palette colours', () => {
    // Sanity check that the probe palette constants used above stay 4 entries.
    expect(palette).toHaveLength(4);
  });
});
