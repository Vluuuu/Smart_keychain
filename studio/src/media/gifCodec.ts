import { GifReader } from 'omggif';
import {
  DISPLAY_SIZE,
  MAX_DECODED_MEMORY_BYTES,
  MAX_GIF_FRAMES,
  MAX_SOURCE_DIMENSION,
  OUTPUT_FRAME_BYTES,
} from '../domain/constants';
import type { EditTransform } from '../domain/imageOps';
import { createSurface, drawTransformed } from './surface';
import { normalizeGifDelayMs, totalDurationMs, trimTimeline } from './timing';
import {
  MediaEngineCancelledError,
  MediaEngineError,
  type ResampleMode,
} from './types';

export interface GifStructureFrame {
  delayMs: number;
  disposal: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GifStructure {
  width: number;
  height: number;
  frameCount: number;
  loopCount: number | null;
  frames: GifStructureFrame[];
  durationMs: number;
}

/** Read GIF structure and normalised frame timing with omggif's GifReader. */
export function readGifStructure(bytes: Uint8Array): GifStructure {
  let reader: GifReader;
  try {
    reader = new GifReader(bytes);
  } catch (error) {
    throw new MediaEngineError(
      'corrupt',
      error instanceof Error ? `GIF could not be decoded: ${error.message}` : 'GIF could not be decoded.',
    );
  }
  const width = reader.width;
  const height = reader.height;
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_SOURCE_DIMENSION ||
    height > MAX_SOURCE_DIMENSION
  ) {
    throw new MediaEngineError(
      'invalid',
      `GIF dimensions ${width} × ${height} are outside the supported range.`,
    );
  }
  const frameCount = reader.numFrames();
  if (frameCount < 1) {
    throw new MediaEngineError('corrupt', 'GIF contains no image frames.');
  }
  if (frameCount > MAX_GIF_FRAMES) {
    throw new MediaEngineError(
      'too_large',
      `GIF has ${frameCount} frames. The browser processing limit is ${MAX_GIF_FRAMES} frames.`,
    );
  }

  const frames: GifStructureFrame[] = [];
  for (let i = 0; i < frameCount; i += 1) {
    let info;
    try {
      info = reader.frameInfo(i);
    } catch (error) {
      throw new MediaEngineError(
        'corrupt',
        error instanceof Error ? `GIF frame ${i + 1} could not be read: ${error.message}` : 'GIF frame could not be read.',
      );
    }
    if (
      info.width < 1 ||
      info.height < 1 ||
      info.x < 0 ||
      info.y < 0 ||
      info.x + info.width > width ||
      info.y + info.height > height
    ) {
      throw new MediaEngineError('corrupt', `GIF frame ${i + 1} lies outside the logical screen.`);
    }
    frames.push({
      delayMs: normalizeGifDelayMs(info.delay),
      disposal: info.disposal ?? 0,
      x: info.x,
      y: info.y,
      width: info.width,
      height: info.height,
    });
  }

  return {
    width,
    height,
    frameCount,
    loopCount: reader.loopCount(),
    frames,
    durationMs: totalDurationMs(frames),
  };
}

export function estimateGifMemoryBytes(
  width: number,
  height: number,
  outputFrames: number,
): number {
  return width * height * 4 * 2 + outputFrames * OUTPUT_FRAME_BYTES;
}

export interface TransformedGifFrame {
  data: Uint8ClampedArray;
  delayMs: number;
}

export interface DecodedGifClip {
  width: number;
  height: number;
  frames: TransformedGifFrame[];
  loopCount: number | null;
  sourceWidth: number;
  sourceHeight: number;
  sourceDurationMs: number;
  trimmed: boolean;
  trimStartMs: number;
  trimEndMs: number;
  durationMs: number;
  effectiveFps: number;
}

export interface DecodeGifOptions {
  bytes: Uint8Array;
  transform: EditTransform;
  resample: ResampleMode;
  /** null preserves transparency; a colour flattens transparent pixels. */
  background: string | null;
  trimStartMs: number;
  trimEndMs: number | null;
  onProgress?: (progress: number) => void;
  isCancelled?: () => boolean;
}

/**
 * Decode an animated GIF with correct disposal compositing (partial frames,
 * restore-background and restore-previous), apply the shared 240 × 240
 * transform to every frame inside the trim window, and return RGBA frames.
 *
 * Only output-sized frames are retained; the source compositing buffers are
 * reused, keeping memory bounded by 2 × source frame + N × 240² RGBA.
 */
export function decodeAndTransformGif(options: DecodeGifOptions): DecodedGifClip {
  const { bytes } = options;
  const structure = readGifStructure(bytes);
  const reader = new GifReader(bytes);
  const srcW = structure.width;
  const srcH = structure.height;

  const timeline = trimTimeline(structure.frames, options.trimStartMs, options.trimEndMs);
  const memory = estimateGifMemoryBytes(srcW, srcH, timeline.frames.length);
  if (memory > MAX_DECODED_MEMORY_BYTES) {
    const neededMb = Math.ceil(memory / (1024 * 1024));
    const limitMb = Math.round(MAX_DECODED_MEMORY_BYTES / (1024 * 1024));
    throw new MediaEngineError(
      'memory',
      `Decoding this GIF needs about ${neededMb} MB of working memory (limit ${limitMb} MB). Trim the clip or use a smaller source.`,
    );
  }

  const delayByFrame = new Map<number, number>();
  let minNeeded = Number.POSITIVE_INFINITY;
  let maxNeeded = 0;
  for (const kept of timeline.frames) {
    delayByFrame.set(kept.frameIndex, (delayByFrame.get(kept.frameIndex) ?? 0) + kept.delayMs);
    if (kept.frameIndex < minNeeded) minNeeded = kept.frameIndex;
    if (kept.frameIndex > maxNeeded) maxNeeded = kept.frameIndex;
  }

  const current = new Uint8ClampedArray(srcW * srcH * 4);
  let snapshot: Uint8ClampedArray | null = null;
  let previousDisposal = 0;
  let previousRect = { x: 0, y: 0, width: 0, height: 0 };

  const sourceSurface = createSurface(srcW, srcH);
  const outputSurface = createSurface(DISPLAY_SIZE, DISPLAY_SIZE);
  const frames: TransformedGifFrame[] = [];

  const clearRect = (x: number, y: number, w: number, h: number) => {
    const start = y * srcW + x;
    for (let row = 0; row < h; row += 1) {
      const from = (start + row * srcW) * 4;
      current.fill(0, from, from + w * 4);
    }
  };

  for (let i = 0; i <= maxNeeded; i += 1) {
    if (options.isCancelled?.()) throw new MediaEngineCancelledError();

    if (i > 0) {
      if (previousDisposal === 2) {
        clearRect(previousRect.x, previousRect.y, previousRect.width, previousRect.height);
      } else if (previousDisposal === 3 && snapshot) {
        current.set(snapshot);
      }
    }

    const frame = structure.frames[i] as GifStructureFrame;
    if (frame.disposal === 3) {
      snapshot = current.slice();
    }
    // A frame's own rectangle is always cleared before its pixels are drawn;
    // omggif leaves transparent pixels untouched.
    clearRect(frame.x, frame.y, frame.width, frame.height);
    try {
      reader.decodeAndBlitFrameRGBA(i, current);
    } catch (error) {
      throw new MediaEngineError(
        'corrupt',
        error instanceof Error
          ? `GIF frame ${i + 1} could not be decoded: ${error.message}`
          : `GIF frame ${i + 1} could not be decoded.`,
      );
    }

    const delay = delayByFrame.get(i);
    if (delay !== undefined && i >= minNeeded) {
      sourceSurface.ctx.putImageData(new ImageData(current, srcW, srcH), 0, 0);
      drawTransformed(
        outputSurface.ctx,
        sourceSurface.canvas,
        srcW,
        srcH,
        options.transform,
        options.resample,
        options.background,
        DISPLAY_SIZE,
      );
      const out = outputSurface.ctx.getImageData(0, 0, DISPLAY_SIZE, DISPLAY_SIZE);
      frames.push({ data: out.data, delayMs: delay });
    }

    previousDisposal = frame.disposal;
    previousRect = { x: frame.x, y: frame.y, width: frame.width, height: frame.height };
    options.onProgress?.((i + 1) / (maxNeeded + 1));
  }

  const durationMs = totalDurationMs(frames);
  return {
    width: DISPLAY_SIZE,
    height: DISPLAY_SIZE,
    frames,
    loopCount: structure.loopCount,
    sourceWidth: srcW,
    sourceHeight: srcH,
    sourceDurationMs: timeline.sourceDurationMs,
    trimmed: timeline.trimmed,
    trimStartMs: timeline.startMs,
    trimEndMs: timeline.endMs,
    durationMs,
    effectiveFps: durationMs > 0 ? (frames.length * 1000) / durationMs : 0,
  };
}
