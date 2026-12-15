import { GIFEncoder, applyPalette, nearestColorIndex, quantize } from 'gifenc';
import type { GifPaletteMode } from './types';
import { MediaEngineCancelledError } from './types';

export interface RgbaFrame {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export function frameHasTransparency(data: Uint8ClampedArray): boolean {
  for (let i = 3; i < data.length; i += 4) {
    if ((data[i] as number) < 128) return true;
  }
  return false;
}

function pickSampleFrames(frames: readonly RgbaFrame[], maxFrames: number): RgbaFrame[] {
  if (frames.length <= maxFrames) return [...frames];
  const picked: RgbaFrame[] = [];
  for (let i = 0; i < maxFrames; i += 1) {
    const index = Math.round((i * (frames.length - 1)) / (maxFrames - 1));
    picked.push(frames[index] as RgbaFrame);
  }
  return picked;
}

/** Collect opaque pixels (RGB + 255 alpha) from frames, sub-sampled to a bounded count. */
export function collectOpaqueSamples(
  frames: readonly RgbaFrame[],
  maxSamples = 120_000,
): Uint8Array {
  const sampleFrames = pickSampleFrames(frames, 8);
  let totalPixels = 0;
  for (const frame of sampleFrames) totalPixels += frame.width * frame.height;
  const stride = Math.max(1, Math.ceil(totalPixels / maxSamples));

  const out = new Uint8Array(maxSamples * 4);
  let cursor = 0;
  let counter = 0;
  for (const frame of sampleFrames) {
    const { data, width, height } = frame;
    const pixels = width * height;
    for (let p = 0; p < pixels; p += 1) {
      if (counter % stride !== 0) {
        counter += 1;
        continue;
      }
      counter += 1;
      const offset = p * 4;
      if ((data[offset + 3] as number) < 128) continue;
      if (cursor + 4 > out.length) break;
      out[cursor] = data[offset] as number;
      out[cursor + 1] = data[offset + 1] as number;
      out[cursor + 2] = data[offset + 2] as number;
      out[cursor + 3] = 255;
      cursor += 4;
    }
  }
  // Return an exact-length copy: gifenc reads the whole underlying ArrayBuffer
  // (new Uint32Array(data.buffer)), so a subarray view would feed trailing zero
  // pixels into quantize() as phantom black samples.
  return out.slice(0, cursor);
}

/** Quantise a palette of at most `maxColors` RGB entries from one or more frames. */
export function buildPalette(frames: readonly RgbaFrame[], maxColors: number): number[][] {
  const colors = Math.max(2, Math.min(256, Math.floor(maxColors)));
  const samples = collectOpaqueSamples(frames);
  if (samples.length === 0) return [[0, 0, 0]];
  const palette = quantize(samples, colors, { format: 'rgb565' });
  if (!palette || palette.length === 0) return [[0, 0, 0]];
  return palette.map((entry) => [
    Math.max(0, Math.min(255, entry[0] ?? 0)),
    Math.max(0, Math.min(255, entry[1] ?? 0)),
    Math.max(0, Math.min(255, entry[2] ?? 0)),
  ]);
}

function clampByte(value: number): number {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

/** Floyd–Steinberg error diffusion onto a fixed palette (serpentine scan). */
export function ditherToPalette(
  data: Uint8ClampedArray,
  palette: number[][],
  width: number,
  height: number,
): Uint8Array {
  const count = width * height;
  const out = new Uint8Array(count);
  const buffer = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    buffer[i * 3] = data[i * 4] as number;
    buffer[i * 3 + 1] = data[i * 4 + 1] as number;
    buffer[i * 3 + 2] = data[i * 4 + 2] as number;
  }

  const cache = new Map<number, number>();
  const nearest = (r: number, g: number, b: number): number => {
    const key = ((r >> 3) << 10) | ((g >> 2) << 5) | (b >> 3);
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const index = nearestColorIndex(palette, [r, g, b]);
    cache.set(key, index);
    return index;
  };

  for (let y = 0; y < height; y += 1) {
    const reverse = (y & 1) === 1;
    const dir = reverse ? -1 : 1;
    for (let step = 0; step < width; step += 1) {
      const x = reverse ? width - 1 - step : step;
      const i = y * width + x;
      if ((data[i * 4 + 3] as number) < 128) {
        out[i] = 0;
        continue;
      }
      const r = clampByte(buffer[i * 3] as number);
      const g = clampByte(buffer[i * 3 + 1] as number);
      const b = clampByte(buffer[i * 3 + 2] as number);
      const index = nearest(r, g, b);
      out[i] = index;
      const entry = palette[index] ?? [0, 0, 0];
      const er = r - (entry[0] as number);
      const eg = g - (entry[1] as number);
      const eb = b - (entry[2] as number);

      const diffuse = (xx: number, yy: number, factor: number) => {
        if (xx < 0 || xx >= width || yy >= height) return;
        const j = (yy * width + xx) * 3;
        buffer[j] = (buffer[j] as number) + er * factor;
        buffer[j + 1] = (buffer[j + 1] as number) + eg * factor;
        buffer[j + 2] = (buffer[j + 2] as number) + eb * factor;
      };
      diffuse(x + dir, y, 7 / 16);
      diffuse(x - dir, y + 1, 3 / 16);
      diffuse(x, y + 1, 5 / 16);
      diffuse(x + dir, y + 1, 1 / 16);
    }
  }
  return out;
}

export interface ApplyPaletteOptions {
  dither: boolean;
  /** When set, pixels with alpha < 128 are mapped to this index. */
  transparentIndex: number | null;
}

export function applyPaletteToFrame(
  frame: RgbaFrame,
  palette: number[][],
  options: ApplyPaletteOptions,
): Uint8Array {
  const { data, width, height } = frame;
  const indices = options.dither
    ? ditherToPalette(data, palette, width, height)
    : applyPalette(data, palette, 'rgb565');
  if (options.transparentIndex !== null) {
    const t = options.transparentIndex;
    const count = width * height;
    for (let i = 0; i < count; i += 1) {
      if ((data[i * 4 + 3] as number) < 128) indices[i] = t;
    }
  }
  return indices;
}

export interface GifEncodeFrame {
  data: Uint8ClampedArray;
  delayMs: number;
}

export interface GifEncodeOptions {
  paletteSize: number;
  dither: boolean;
  paletteMode: GifPaletteMode;
  /** null = no loop extension (play once), 0 = loop forever, n = repeat n times. */
  loopCount: number | null;
  preserveTransparency: boolean;
  onProgress?: (done: number, total: number) => void;
  isCancelled?: () => boolean;
}

export interface GifEncodeOutput {
  bytes: Uint8Array;
  /** True when source transparency was preserved (full frames, disposal 2). */
  hasTransparency: boolean;
  /** True when opaque frames were written as inter-frame delta frames. */
  usesDeltaFrames: boolean;
  paletteCount: number;
}

/** Quantised RGB triples for a frame's palette indices, used for delta diffs. */
function quantisedRgb(
  indices: Uint8Array,
  palette: number[][],
  out: Uint8Array,
): void {
  const count = indices.length;
  for (let i = 0; i < count; i += 1) {
    const entry = palette[indices[i] as number] ?? [0, 0, 0];
    const offset = i * 3;
    out[offset] = entry[0] as number;
    out[offset + 1] = entry[1] as number;
    out[offset + 2] = entry[2] as number;
  }
}

/**
 * Encode composited frames as a real GIF89a stream with gifenc.
 * Every frame is re-quantised and LZW-compressed — nothing is faked by
 * patching metadata.
 *
 * Encoding modes:
 *  - Opaque animations (no preserved transparency, 2+ frames) are written as
 *    inter-frame delta frames: frame 0 is a full opaque frame, and each later
 *    frame stores only the top-left anchored region containing changed pixels
 *    (unchanged pixels use a reserved transparent index, disposal 1). This is
 *    the same technique optimised GIFs use, keeps output pixel-exact, and
 *    avoids re-encode size inflation.
 *  - Animations with preserved transparency are written as full frames with a
 *    transparent index and disposal 2, so each frame's alpha is independent of
 *    the previous frame.
 */
export function encodeGifFrames(
  frames: readonly GifEncodeFrame[],
  width: number,
  height: number,
  options: GifEncodeOptions,
): GifEncodeOutput {
  if (frames.length === 0) {
    throw new Error('Cannot encode a GIF without frames.');
  }

  const hasTransparency =
    options.preserveTransparency &&
    frames.some((frame) => frameHasTransparency(frame.data));
  const usesDeltaFrames = !hasTransparency && frames.length > 1;
  const needsTransparentIndex = hasTransparency || usesDeltaFrames;
  const reserve = needsTransparentIndex ? 1 : 0;
  const maxOpaque = Math.max(1, Math.min(256 - reserve, Math.floor(options.paletteSize) - reserve));
  const repeat = options.loopCount === null ? -1 : options.loopCount;
  const encoder = GIFEncoder({ initialCapacity: 64 * 1024 });

  let globalPalette: number[][] | null = null;
  let globalFramePalette: number[][] | null = null;
  let maxPaletteCount = 0;

  if (options.paletteMode === 'global') {
    globalPalette = buildPalette(
      frames.map((frame) => ({ data: frame.data, width, height })),
      maxOpaque,
    );
    globalFramePalette = needsTransparentIndex ? [...globalPalette, [0, 0, 0]] : globalPalette;
    maxPaletteCount = globalFramePalette.length;
  }

  // Double-buffered quantised RGB of the previous frame for delta diffs.
  let previousRgb: Uint8Array | null = null;
  let currentRgb: Uint8Array | null = usesDeltaFrames ? new Uint8Array(width * height * 3) : null;

  for (let i = 0; i < frames.length; i += 1) {
    if (options.isCancelled?.()) {
      throw new MediaEngineCancelledError();
    }
    const frame = frames[i] as GifEncodeFrame;
    const palette = globalPalette ?? buildPalette([{ data: frame.data, width, height }], maxOpaque);
    let transparentIndex: number | null = null;
    let framePalette = palette;
    if (needsTransparentIndex) {
      transparentIndex = palette.length;
      framePalette = [...palette, [0, 0, 0]];
    }
    if (framePalette.length > maxPaletteCount) maxPaletteCount = framePalette.length;

    const indices = applyPaletteToFrame(
      { data: frame.data, width, height },
      palette,
      { dither: options.dither, transparentIndex: hasTransparency ? transparentIndex : null },
    );

    let paletteForFrame: number[][] | null;
    if (options.paletteMode === 'global') {
      paletteForFrame = i === 0 ? globalFramePalette : null;
    } else {
      paletteForFrame = framePalette;
    }

    if (usesDeltaFrames && currentRgb && transparentIndex !== null) {
      quantisedRgb(indices, palette, currentRgb);
      if (i === 0 || !previousRgb) {
        // First frame: full opaque canvas, left in place for delta frames.
        encoder.writeFrame(indices, width, height, {
          palette: paletteForFrame,
          delay: frame.delayMs,
          repeat,
          transparent: false,
          transparentIndex: 0,
          dispose: 1,
        });
      } else {
        // Top-left anchored region (0,0)-(maxX,maxY) containing changed pixels.
        let maxX = -1;
        let maxY = -1;
        let changed = 0;
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const offset = (y * width + x) * 3;
            if (
              currentRgb[offset] !== previousRgb[offset] ||
              currentRgb[offset + 1] !== previousRgb[offset + 1] ||
              currentRgb[offset + 2] !== previousRgb[offset + 2]
            ) {
              changed += 1;
              if (x > maxX) maxX = x;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (changed === 0) {
          // Nothing changed: a 1×1 opaque frame preserves timing without pixels moving.
          encoder.writeFrame(new Uint8Array([indices[0] as number]), 1, 1, {
            palette: paletteForFrame,
            delay: frame.delayMs,
            repeat,
            transparent: true,
            transparentIndex,
            dispose: 1,
          });
        } else {
          const deltaWidth = maxX + 1;
          const deltaHeight = maxY + 1;
          const delta = new Uint8Array(deltaWidth * deltaHeight);
          delta.fill(transparentIndex);
          for (let y = 0; y < deltaHeight; y += 1) {
            for (let x = 0; x < deltaWidth; x += 1) {
              const offset = (y * width + x) * 3;
              if (
                currentRgb[offset] !== previousRgb[offset] ||
                currentRgb[offset + 1] !== previousRgb[offset + 1] ||
                currentRgb[offset + 2] !== previousRgb[offset + 2]
              ) {
                delta[y * deltaWidth + x] = indices[y * width + x] as number;
              }
            }
          }
          encoder.writeFrame(delta, deltaWidth, deltaHeight, {
            palette: paletteForFrame,
            delay: frame.delayMs,
            repeat,
            transparent: true,
            transparentIndex,
            dispose: 1,
          });
        }
      }
      // Swap the RGB buffers so the next frame diffs against this one.
      const swap = previousRgb;
      previousRgb = currentRgb;
      currentRgb = swap ?? new Uint8Array(width * height * 3);
    } else {
      encoder.writeFrame(indices, width, height, {
        palette: paletteForFrame,
        delay: frame.delayMs,
        repeat,
        transparent: hasTransparency,
        transparentIndex: hasTransparency ? (transparentIndex ?? 0) : 0,
        dispose: hasTransparency ? 2 : 1,
      });
    }
    options.onProgress?.(i + 1, frames.length);
  }

  encoder.finish();
  return { bytes: encoder.bytes(), hasTransparency, usesDeltaFrames, paletteCount: maxPaletteCount };
}
