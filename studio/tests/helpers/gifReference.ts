/**
 * Independent GIF89a reference compositor for M2.1 regression tests and the
 * benchmark harness. It deliberately shares no compositing code with
 * `src/media/gifCodec.ts`:
 *
 *  - each frame is decoded alone onto a zeroed full-screen layer with omggif
 *    (opaque pixels become alpha 255, transparent-index pixels stay alpha 0);
 *  - this module then merges only the layer's opaque pixels into a canvas using
 *    the browser-verified rules: transparent initial canvas (logical-screen
 *    background index ignored), disposal 0/1 leave, disposal 2 clears the
 *    previous frame rectangle to transparent, disposal 3 restores the snapshot
 *    taken before the previous frame, and transparent pixels retain what is
 *    underneath.
 *
 * The output was cross-checked pixel-for-pixel against Chrome's ImageDecoder
 * (see scripts/verify-owner-gif.mjs and the benchmark's referenceMatchesChrome
 * flag).
 */
import { GifReader } from 'omggif';

export interface ReferenceFrame {
  data: Uint8ClampedArray;
  delayMs: number;
  disposal: number;
  x: number;
  y: number;
  width: number;
  height: number;
  transparentIndex: number | null;
}

export interface ReferenceClip {
  width: number;
  height: number;
  loopCount: number | null;
  frames: ReferenceFrame[];
}

function normalizeDelayMs(rawCs: number): number {
  return rawCs <= 1 ? 100 : rawCs * 10;
}

export function referenceComposite(bytes: Uint8Array): ReferenceClip {
  const reader = new GifReader(bytes);
  const width = reader.width;
  const height = reader.height;
  const canvas = new Uint8ClampedArray(width * height * 4);
  let snapshot: Uint8ClampedArray | null = null;
  let previousDisposal = 0;
  let previousRect = { x: 0, y: 0, width: 0, height: 0 };
  const frames: ReferenceFrame[] = [];

  for (let i = 0; i < reader.numFrames(); i += 1) {
    const info = reader.frameInfo(i);
    if (i > 0) {
      if (previousDisposal === 2) {
        for (let row = 0; row < previousRect.height; row += 1) {
          const from = ((previousRect.y + row) * width + previousRect.x) * 4;
          canvas.fill(0, from, from + previousRect.width * 4);
        }
      } else if (previousDisposal === 3) {
        if (snapshot) canvas.set(snapshot);
        else canvas.fill(0);
      }
    }
    if ((info.disposal ?? 0) === 3) {
      snapshot = canvas.slice();
    }
    const layer = new Uint8ClampedArray(width * height * 4);
    reader.decodeAndBlitFrameRGBA(i, layer);
    for (let row = 0; row < info.height; row += 1) {
      const rowStart = ((info.y + row) * width + info.x) * 4;
      for (let col = 0; col < info.width; col += 1) {
        const offset = rowStart + col * 4;
        if (layer[offset + 3] === 255) {
          canvas[offset] = layer[offset] as number;
          canvas[offset + 1] = layer[offset + 1] as number;
          canvas[offset + 2] = layer[offset + 2] as number;
          canvas[offset + 3] = 255;
        }
      }
    }
    frames.push({
      data: canvas.slice(),
      delayMs: normalizeDelayMs(info.delay),
      disposal: info.disposal ?? 0,
      x: info.x,
      y: info.y,
      width: info.width,
      height: info.height,
      transparentIndex: info.transparent_index,
    });
    previousDisposal = info.disposal ?? 0;
    previousRect = { x: info.x, y: info.y, width: info.width, height: info.height };
  }
  return { width, height, loopCount: reader.loopCount(), frames };
}

/**
 * Reproduction of the pre-M2.1 decoder for local before/after screenshots.
 * It intentionally repeats the historical bug: every frame rectangle is
 * cleared to transparent before blitting, destroying pixels that transparent
 * delta frames are supposed to retain. Never use it as a reference decoder.
 */
export function legacyClearRectComposite(bytes: Uint8Array): ReferenceClip {
  const reader = new GifReader(bytes);
  const width = reader.width;
  const height = reader.height;
  const canvas = new Uint8ClampedArray(width * height * 4);
  let snapshot: Uint8ClampedArray | null = null;
  let previousDisposal = 0;
  let previousRect = { x: 0, y: 0, width: 0, height: 0 };
  const frames: ReferenceFrame[] = [];

  const clearRect = (x: number, y: number, w: number, h: number) => {
    for (let row = 0; row < h; row += 1) {
      const from = ((y + row) * width + x) * 4;
      canvas.fill(0, from, from + w * 4);
    }
  };

  for (let i = 0; i < reader.numFrames(); i += 1) {
    const info = reader.frameInfo(i);
    if (i > 0) {
      if (previousDisposal === 2) {
        clearRect(previousRect.x, previousRect.y, previousRect.width, previousRect.height);
      } else if (previousDisposal === 3) {
        if (snapshot) canvas.set(snapshot);
        else canvas.fill(0);
      }
    }
    if ((info.disposal ?? 0) === 3) {
      snapshot = canvas.slice();
    }
    // The historical bug: the frame rectangle is always cleared first.
    clearRect(info.x, info.y, info.width, info.height);
    const layer = new Uint8ClampedArray(width * height * 4);
    reader.decodeAndBlitFrameRGBA(i, layer);
    for (let row = 0; row < info.height; row += 1) {
      const rowStart = ((info.y + row) * width + info.x) * 4;
      for (let col = 0; col < info.width; col += 1) {
        const offset = rowStart + col * 4;
        if (layer[offset + 3] === 255) {
          canvas[offset] = layer[offset] as number;
          canvas[offset + 1] = layer[offset + 1] as number;
          canvas[offset + 2] = layer[offset + 2] as number;
          canvas[offset + 3] = 255;
        }
      }
    }
    frames.push({
      data: canvas.slice(),
      delayMs: normalizeDelayMs(info.delay),
      disposal: info.disposal ?? 0,
      x: info.x,
      y: info.y,
      width: info.width,
      height: info.height,
      transparentIndex: info.transparent_index,
    });
    previousDisposal = info.disposal ?? 0;
    previousRect = { x: info.x, y: info.y, width: info.width, height: info.height };
  }
  return { width, height, loopCount: reader.loopCount(), frames };
}

export function countTransparentPixels(data: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 3; i < data.length; i += 4) {
    if ((data[i] as number) < 128) count += 1;
  }
  return count;
}

export function totalTransparentPixels(frames: readonly ReferenceFrame[]): number {
  let total = 0;
  for (const frame of frames) total += countTransparentPixels(frame.data);
  return total;
}

export function pixelAt(
  data: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): number[] {
  const offset = (y * width + x) * 4;
  return [
    data[offset] as number,
    data[offset + 1] as number,
    data[offset + 2] as number,
    data[offset + 3] as number,
  ];
}

export interface FrameDiff {
  mismatches: number;
  /** Mean absolute per-channel difference across all RGBA channels (0..255). */
  meanAbsDiff: number;
  /** Fraction (0..1) of pixels that match exactly. */
  exactFraction: number;
  firstMismatch: { x: number; y: number; actual: number[]; expected: number[] } | null;
}

export function diffRgba(
  actual: Uint8ClampedArray,
  expected: Uint8ClampedArray,
  width: number,
): FrameDiff {
  let mismatches = 0;
  let totalAbs = 0;
  let firstMismatch: FrameDiff['firstMismatch'] = null;
  const pixels = expected.length / 4;
  for (let i = 0; i < expected.length; i += 4) {
    const a0 = actual[i] as number;
    const a1 = actual[i + 1] as number;
    const a2 = actual[i + 2] as number;
    const a3 = actual[i + 3] as number;
    const e0 = expected[i] as number;
    const e1 = expected[i + 1] as number;
    const e2 = expected[i + 2] as number;
    const e3 = expected[i + 3] as number;
    if (a0 !== e0 || a1 !== e1 || a2 !== e2 || a3 !== e3) {
      mismatches += 1;
      totalAbs +=
        Math.abs(a0 - e0) + Math.abs(a1 - e1) + Math.abs(a2 - e2) + Math.abs(a3 - e3);
      if (!firstMismatch) {
        const p = i / 4;
        const x = p % width;
        const y = Math.floor(p / width);
        firstMismatch = { x, y, actual: [a0, a1, a2, a3], expected: [e0, e1, e2, e3] };
      }
    }
  }
  return {
    mismatches,
    meanAbsDiff: totalAbs / expected.length,
    exactFraction: (pixels - mismatches) / pixels,
    firstMismatch,
  };
}

/** FNV-1a hash of RGBA bytes, used for compact reference comparisons. */
export function hashRgba(data: Uint8ClampedArray): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i += 1) {
    h ^= data[i] as number;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export interface OutputFrameComparison {
  frame: number;
  nearestSource: number;
  meanAbsDiff: number;
  exactFraction: number;
}

/**
 * Compare each output frame against the closest source frame (coarse sample
 * search, then exact diff). Used by the benchmark to validate rendered pixel
 * content, including when frames were dropped or trimmed.
 */
export function compareOutputToSource(
  outputFrames: readonly ReferenceFrame[],
  sourceFrames: readonly ReferenceFrame[],
  width: number,
  height: number,
): OutputFrameComparison[] {
  const comparisons: OutputFrameComparison[] = [];
  const pixelCount = width * height;
  const stride = Math.max(1, Math.floor(pixelCount / 1500));
  for (let i = 0; i < outputFrames.length; i += 1) {
    const out = (outputFrames[i] as ReferenceFrame).data;
    let bestIndex = 0;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let j = 0; j < sourceFrames.length; j += 1) {
      const src = (sourceFrames[j] as ReferenceFrame).data;
      let score = 0;
      for (let p = 0; p < pixelCount; p += stride) {
        const o = p * 4;
        score +=
          Math.abs((out[o] as number) - (src[o] as number)) +
          Math.abs((out[o + 1] as number) - (src[o + 1] as number)) +
          Math.abs((out[o + 2] as number) - (src[o + 2] as number)) +
          Math.abs((out[o + 3] as number) - (src[o + 3] as number));
        if (score >= bestScore) break;
      }
      if (score < bestScore) {
        bestScore = score;
        bestIndex = j;
      }
    }
    const diff = diffRgba(out, (sourceFrames[bestIndex] as ReferenceFrame).data, width);
    comparisons.push({
      frame: i,
      nearestSource: bestIndex,
      meanAbsDiff: Number(diff.meanAbsDiff.toFixed(3)),
      exactFraction: Number(diff.exactFraction.toFixed(4)),
    });
  }
  return comparisons;
}
