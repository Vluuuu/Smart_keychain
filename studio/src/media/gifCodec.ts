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
  /** GCE transparent colour index within the frame's active palette, or null. */
  transparentIndex: number | null;
  /** True when the frame carries its own local colour table. */
  hasLocalPalette: boolean;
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
      transparentIndex:
        info.transparent_index === null || info.transparent_index === undefined
          ? null
          : info.transparent_index,
      hasLocalPalette: Boolean(info.has_local_palette),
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

export interface DecodedSourceFrame {
  /** Copy of the composited logical-screen RGBA canvas after this frame. */
  data: Uint8ClampedArray;
  delayMs: number;
  disposal: number;
  x: number;
  y: number;
  width: number;
  height: number;
  transparentIndex: number | null;
  hasLocalPalette: boolean;
}

export interface DecodedSourceClip {
  width: number;
  height: number;
  loopCount: number | null;
  durationMs: number;
  frames: DecodedSourceFrame[];
}

/**
 * Stateful GIF89a frame compositor. Frames must be rendered in sequence
 * (0, 1, 2, …). It keeps one logical-screen RGBA canvas plus a snapshot only
 * while a "restore to previous" frame is on screen, so memory stays at two
 * source-sized buffers regardless of frame count.
 *
 * Compositing rules (verified pixel-for-pixel against Chrome's ImageDecoder
 * and Pillow on disposal/background/transparency probes):
 *  - The logical screen starts fully transparent. The Logical Screen
 *    Descriptor's background colour index is not used: browsers and web GIF
 *    decoders clear disposal-2 areas to transparent, and the studio renders in
 *    the browser. Forcing an opaque background here would corrupt the alpha of
 *    genuinely transparent animations.
 *  - Before frame i is drawn, frame i-1's disposal is applied:
 *      0/1 (and reserved 4–7): leave the canvas untouched;
 *      2 (restore to background): clear frame i-1's rectangle to transparent;
 *      3 (restore to previous): restore the snapshot taken before frame i-1.
 *  - A frame with disposal 3 snapshots the canvas before it is drawn.
 *  - Frame pixels are blitted with omggif, which writes opaque pixels inside
 *    the frame rectangle and skips transparent-index pixels (in the frame's
 *    active global or local palette) so whatever is underneath is retained.
 *    Pixels outside the frame rectangle are never touched. The frame rectangle
 *    is deliberately NOT cleared first: partial delta frames rely on retained
 *    pixels, and clearing would punch transparent holes through them.
 */
class GifFrameCompositor {
  private readonly reader: GifReader;
  private readonly structure: GifStructure;
  private readonly canvas: Uint8ClampedArray<ArrayBuffer>;
  private snapshot: Uint8ClampedArray<ArrayBuffer> | null = null;
  private previousDisposal = 0;
  private previousRect = { x: 0, y: 0, width: 0, height: 0 };
  private nextIndex = 0;

  constructor(bytes: Uint8Array, structure: GifStructure) {
    this.structure = structure;
    this.reader = new GifReader(bytes);
    this.canvas = new Uint8ClampedArray(structure.width * structure.height * 4);
  }

  /** Composite the next frame and return the shared canvas (do not mutate). */
  next(): Uint8ClampedArray<ArrayBuffer> {
    const index = this.nextIndex;
    const frame = this.structure.frames[index];
    if (!frame) {
      throw new MediaEngineError('internal', `GIF frame ${index + 1} is out of range.`);
    }

    if (index > 0) {
      if (this.previousDisposal === 2) {
        this.clearRect(
          this.previousRect.x,
          this.previousRect.y,
          this.previousRect.width,
          this.previousRect.height,
        );
      } else if (this.previousDisposal === 3) {
        if (this.snapshot) this.canvas.set(this.snapshot);
        else this.canvas.fill(0);
      }
    }

    if (frame.disposal === 3) {
      this.snapshot = this.canvas.slice();
    }

    try {
      this.reader.decodeAndBlitFrameRGBA(index, this.canvas);
    } catch (error) {
      throw new MediaEngineError(
        'corrupt',
        error instanceof Error
          ? `GIF frame ${index + 1} could not be decoded: ${error.message}`
          : `GIF frame ${index + 1} could not be decoded.`,
      );
    }

    this.previousDisposal = frame.disposal;
    this.previousRect = { x: frame.x, y: frame.y, width: frame.width, height: frame.height };
    this.nextIndex += 1;
    return this.canvas;
  }

  private clearRect(x: number, y: number, width: number, height: number): void {
    const screenWidth = this.structure.width;
    const start = y * screenWidth + x;
    for (let row = 0; row < height; row += 1) {
      const from = (start + row * screenWidth) * 4;
      this.canvas.fill(0, from, from + width * 4);
    }
  }
}

/**
 * Decode and composite every frame of a GIF at its source resolution.
 * Pure function (no canvas required) used by regression tests and benchmarks
 * to verify pixel content against an independent reference decoder.
 */
export function decodeGifSourceFrames(bytes: Uint8Array): DecodedSourceClip {
  const structure = readGifStructure(bytes);
  const compositor = new GifFrameCompositor(bytes, structure);
  const frames: DecodedSourceFrame[] = [];
  for (let i = 0; i < structure.frames.length; i += 1) {
    const frame = structure.frames[i] as GifStructureFrame;
    const canvas = compositor.next();
    frames.push({
      data: canvas.slice(),
      delayMs: frame.delayMs,
      disposal: frame.disposal,
      x: frame.x,
      y: frame.y,
      width: frame.width,
      height: frame.height,
      transparentIndex: frame.transparentIndex,
      hasLocalPalette: frame.hasLocalPalette,
    });
  }
  return {
    width: structure.width,
    height: structure.height,
    loopCount: structure.loopCount,
    durationMs: structure.durationMs,
    frames,
  };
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
 * Decode an animated GIF with correct GIF89a disposal compositing (partial
 * delta frames, restore-background and restore-previous, global/local palette
 * transparency), apply the shared 240 × 240 transform to every frame inside
 * the trim window, and return RGBA frames.
 *
 * Only output-sized frames are retained; the source compositing buffers are
 * reused (canvas + optional disposal-3 snapshot), keeping memory bounded by
 * 2 × source frame + N × 240² RGBA.
 */
export function decodeAndTransformGif(options: DecodeGifOptions): DecodedGifClip {
  const { bytes } = options;
  const structure = readGifStructure(bytes);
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

  // Every frame from 0 up to maxNeeded must be composited in order so the
  // canvas state at the first kept frame (and any disposal-3 snapshot) is
  // correct, even when trimming skips earlier frames from the output.
  const compositor = new GifFrameCompositor(bytes, structure);
  const sourceSurface = createSurface(srcW, srcH);
  const outputSurface = createSurface(DISPLAY_SIZE, DISPLAY_SIZE);
  const frames: TransformedGifFrame[] = [];

  for (let i = 0; i <= maxNeeded; i += 1) {
    if (options.isCancelled?.()) throw new MediaEngineCancelledError();

    const current = compositor.next();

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
