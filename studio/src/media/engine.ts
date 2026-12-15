import { DISPLAY_SIZE, MAX_FILE_BYTES, MIME_BY_KIND } from '../domain/constants';
import { formatBytes } from '../domain/format';
import { decodeAndTransformGif } from './gifCodec';
import { encodeGifFrames } from './palette';
import { createSurface, decodeImageBitmap, drawTransformed, encodeSurface } from './surface';
import { planFps } from './timing';
import {
  MediaEngineCancelledError,
  MediaEngineError,
  type EffectiveSettings,
  type EngineProgress,
  type GifJob,
  type GifOutputInfo,
  type GifPaletteMode,
  type GifPaletteSize,
  type GifTargetFps,
  type MediaJob,
  type MediaOptimizeResult,
  type OptimizationPreset,
  type PhotoJob,
} from './types';

export interface EngineHooks {
  onProgress?: (progress: EngineProgress) => void;
  isCancelled?: () => boolean;
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function assertNotCancelled(hooks: EngineHooks): void {
  if (hooks.isCancelled?.()) throw new MediaEngineCancelledError();
}

function compressionRatio(sourceSize: number, outputSize: number): number {
  if (sourceSize <= 0) return 0;
  return 1 - outputSize / sourceSize;
}

function isCompliant(source: { width: number; height: number; size: number }, targetBytes: number): boolean {
  return source.width === DISPLAY_SIZE && source.height === DISPLAY_SIZE && source.size <= targetBytes;
}

function hasDefaultTransform(transform: PhotoJob['settings']['transform']): boolean {
  return (
    transform.rotation === 0 &&
    transform.zoom === 1 &&
    transform.fit === 'cover' &&
    transform.offsetX === 0 &&
    transform.offsetY === 0
  );
}

/**
 * A compliant source may only be preserved byte-for-byte when the requested
 * settings would not change its pixels or timing. Explicit edits (crop, rotate,
 * trim, format change, FPS cap, flattening transparency) always re-encode.
 */
function canPreservePhoto(job: PhotoJob): boolean {
  const settings = job.settings;
  if (!hasDefaultTransform(settings.transform)) return false;
  if (job.source.kind === 'png') return settings.format === 'png' && settings.keepTransparency;
  return settings.format === 'jpeg';
}

function canPreserveGif(job: GifJob): boolean {
  const settings = job.settings;
  return (
    hasDefaultTransform(settings.transform) &&
    settings.trimStartMs === 0 &&
    settings.trimEndMs === null &&
    settings.targetFps === 0 &&
    settings.preserveTransparency
  );
}

function passthroughResult(
  job: MediaJob,
  start: number,
  targetBytes: number,
): MediaOptimizeResult {
  const source = job.source;
  const bytes = new Uint8Array(job.bytes);
  const gif: GifOutputInfo | undefined =
    source.kind === 'gif' && source.gif
      ? {
          ...source.gif,
          effectiveFps:
            source.gif.durationMs > 0 ? (source.gif.frameCount * 1000) / source.gif.durationMs : 0,
          trimmed: false,
        }
      : undefined;
  const effective: EffectiveSettings =
    job.kind === 'photo'
      ? {
          resample: job.settings.resample,
          background: job.settings.background,
          format: job.settings.format,
          keepTransparency: job.settings.format === 'png' ? job.settings.keepTransparency : false,
        }
      : {
          resample: job.settings.resample,
          background: job.settings.background,
          paletteSize: job.settings.paletteSize,
          paletteMode: job.settings.paletteMode,
          dither: job.settings.dither,
          targetFps: job.settings.targetFps,
          effectiveFps: gif?.effectiveFps ?? 0,
          trimStartMs: 0,
          trimEndMs: source.gif?.durationMs ?? 0,
          preserveTransparency: job.settings.preserveTransparency,
        };

  return {
    kind: source.kind,
    mimeType: MIME_BY_KIND[source.kind],
    bytes,
    size: source.size,
    width: source.width,
    height: source.height,
    passthrough: true,
    sourceSize: source.size,
    sourceWidth: source.width,
    sourceHeight: source.height,
    compressionRatio: 0,
    ...(gif ? { gif } : {}),
    targetBytes,
    targetMet: source.size <= targetBytes,
    preset: job.preset,
    autoTune: job.autoTune,
    tradeoffs: ['Already within the 240 × 240 / 512 KB device profile — original bytes preserved.'],
    effective,
    attempts: 0,
    elapsedMs: now() - start,
  };
}

// ---------------------------------------------------------------------------
// Photo engine
// ---------------------------------------------------------------------------

export function photoQualityLadder(baseQuality: number): number[] {
  const start = Math.min(1, Math.max(0.4, baseQuality));
  const ladder: number[] = [Math.round(start * 100) / 100];
  let q = start;
  while (q - 0.08 > 0.42) {
    q -= 0.08;
    ladder.push(Math.round(q * 100) / 100);
  }
  if (ladder[ladder.length - 1] !== 0.4) ladder.push(0.4);
  return ladder;
}

async function processPhoto(job: PhotoJob, hooks: EngineHooks): Promise<MediaOptimizeResult> {
  const start = now();
  const targetBytes = job.targetBytes > 0 ? job.targetBytes : MAX_FILE_BYTES;
  const settings = job.settings;
  const source = job.source;

  if (job.preserveOriginal && isCompliant(source, targetBytes) && canPreservePhoto(job)) {
    hooks.onProgress?.({ phase: 'encode', progress: 1, message: 'Source already meets the device profile.' });
    return passthroughResult(job, start, targetBytes);
  }

  hooks.onProgress?.({ phase: 'decode', progress: 0.05, message: 'Decoding image…' });
  assertNotCancelled(hooks);
  const bitmap = await decodeImageBitmap(new Uint8Array(job.bytes), job.sourceMime);
  const sourceWidth = bitmap.width;
  const sourceHeight = bitmap.height;

  try {
    assertNotCancelled(hooks);
    hooks.onProgress?.({ phase: 'transform', progress: 0.2, message: 'Framing the 240 × 240 output…' });

    const surface = createSurface(DISPLAY_SIZE, DISPLAY_SIZE);
    const background =
      settings.format === 'png'
        ? settings.keepTransparency
          ? null
          : settings.background
        : settings.background;
    drawTransformed(
      surface.ctx,
      bitmap,
      sourceWidth,
      sourceHeight,
      settings.transform,
      settings.resample,
      background,
      DISPLAY_SIZE,
    );

    const ladder =
      settings.format === 'jpeg'
        ? job.autoTune
          ? photoQualityLadder(settings.quality)
          : [Math.min(1, Math.max(0.4, settings.quality))]
        : [null];

    let best: { bytes: Uint8Array; quality: number | null } | null = null;
    let attempts = 0;
    let chosen: { bytes: Uint8Array; quality: number | null } | null = null;

    for (let i = 0; i < ladder.length; i += 1) {
      assertNotCancelled(hooks);
      const quality = ladder[i] ?? null;
      hooks.onProgress?.({
        phase: 'encode',
        progress: 0.25 + (0.7 * i) / ladder.length,
        message:
          quality !== null
            ? `Encoding JPEG at ${Math.round(quality * 100)}% quality…`
            : 'Encoding PNG…',
        attempt: i + 1,
        attempts: ladder.length,
      });
      const bytes =
        settings.format === 'jpeg'
          ? await encodeSurface(surface, 'image/jpeg', quality ?? 0.9)
          : await encodeSurface(surface, 'image/png');
      attempts += 1;
      const candidate = { bytes, quality };
      if (!best || candidate.bytes.length < best.bytes.length) best = candidate;
      if (candidate.bytes.length <= targetBytes) {
        chosen = candidate;
        break;
      }
    }

    assertNotCancelled(hooks);
    const result = chosen ?? best;
    if (!result) throw new MediaEngineError('internal', 'No image output was produced.');

    const size = result.bytes.length;
    const targetMet = size <= targetBytes;
    const tradeoffs: string[] = [];
    let message: string | undefined;

    if (settings.format === 'jpeg' && result.quality !== null) {
      const requested = Math.round(Math.min(1, Math.max(0.4, settings.quality)) * 100);
      const actual = Math.round(result.quality * 100);
      if (actual < requested) {
        tradeoffs.push(
          `JPEG quality reduced ${requested}% → ${actual}% to meet the ${formatBytes(targetBytes)} device limit.`,
        );
      }
    }

    if (!targetMet) {
      if (settings.format === 'png') {
        message = `PNG output is ${formatBytes(size)}, above the ${formatBytes(targetBytes)} device limit. Switch the output format to JPEG or lower the resolution in a separate tool.`;
      } else {
        message = `Could not reach ${formatBytes(targetBytes)} even at the lowest JPEG quality (smallest: ${formatBytes(size)}). Try the Maximum Storage preset or a simpler image.`;
      }
    }

    const effective: EffectiveSettings = {
      resample: settings.resample,
      background: settings.background,
      format: settings.format,
      ...(settings.format === 'jpeg' && result.quality !== null
        ? { quality: Math.round(result.quality * 100) / 100 }
        : {}),
      ...(settings.format === 'png' ? { keepTransparency: settings.keepTransparency } : {}),
    };

    hooks.onProgress?.({ phase: 'encode', progress: 1, message: 'Photo optimized.' });

    return {
      kind: settings.format,
      mimeType: MIME_BY_KIND[settings.format],
      bytes: result.bytes,
      size,
      width: DISPLAY_SIZE,
      height: DISPLAY_SIZE,
      passthrough: false,
      sourceSize: source.size,
      sourceWidth,
      sourceHeight,
      compressionRatio: compressionRatio(source.size, size),
      targetBytes,
      targetMet,
      preset: job.preset,
      autoTune: job.autoTune,
      tradeoffs,
      ...(message ? { message } : {}),
      effective,
      attempts,
      elapsedMs: now() - start,
    };
  } finally {
    bitmap.close();
  }
}

// ---------------------------------------------------------------------------
// Animated GIF engine
// ---------------------------------------------------------------------------

export interface GifParamSet {
  paletteSize: GifPaletteSize;
  dither: boolean;
  paletteMode: GifPaletteMode;
  targetFps: GifTargetFps;
}

export function sameGifParams(a: GifParamSet, b: GifParamSet): boolean {
  return (
    a.paletteSize === b.paletteSize &&
    a.dither === b.dither &&
    a.paletteMode === b.paletteMode &&
    a.targetFps === b.targetFps
  );
}

/**
 * Ordered auto-tuning ladder. Quality is preserved as long as possible:
 * dithering and per-frame palettes are dropped first, then the palette is
 * halved down to 16 colours, and only then is the frame rate reduced (always
 * preserving total duration).
 */
export function buildGifLadder(base: GifParamSet, sourceFps: number): GifParamSet[] {
  const out: GifParamSet[] = [];
  const add = (params: GifParamSet) => {
    if (!out.some((existing) => sameGifParams(existing, params))) out.push(params);
  };

  let current: GifParamSet = { ...base };
  add(current);

  if (current.dither) {
    current = { ...current, dither: false };
    add(current);
  }
  if (current.paletteMode === 'per-frame') {
    current = { ...current, paletteMode: 'global' };
    add(current);
  }

  let palette: number = current.paletteSize;
  while (palette > 16) {
    palette = Math.max(16, Math.floor(palette / 2));
    current = { ...current, paletteSize: palette as GifPaletteSize };
    add(current);
  }

  const fpsSteps: readonly GifTargetFps[] = [20, 15, 12, 10, 5];
  let currentFps = current.targetFps;
  const startFps = currentFps === 0 ? sourceFps : currentFps;
  for (const fps of fpsSteps) {
    const belowStart = fps < startFps - 0.5;
    const belowCurrent = currentFps === 0 || fps < currentFps;
    if (belowStart && belowCurrent) {
      currentFps = fps;
      current = { ...current, targetFps: fps };
      add(current);
    }
  }
  return out;
}

interface GifAttempt {
  bytes: Uint8Array;
  params: GifParamSet;
  frameCount: number;
  durationMs: number;
  effectiveFps: number;
  fpsReduced: boolean;
  paletteCount: number;
}

async function processGif(job: GifJob, hooks: EngineHooks): Promise<MediaOptimizeResult> {
  const start = now();
  const targetBytes = job.targetBytes > 0 ? job.targetBytes : MAX_FILE_BYTES;
  const settings = job.settings;
  const source = job.source;

  if (job.preserveOriginal && source.kind === 'gif' && isCompliant(source, targetBytes) && canPreserveGif(job)) {
    hooks.onProgress?.({ phase: 'encode', progress: 1, message: 'Source already meets the device profile.' });
    return passthroughResult(job, start, targetBytes);
  }

  const sourceBytes = new Uint8Array(job.bytes);
  hooks.onProgress?.({ phase: 'decode', progress: 0.02, message: 'Reading GIF structure…' });
  assertNotCancelled(hooks);

  let clip;
  try {
    clip = decodeAndTransformGif({
      bytes: sourceBytes,
      transform: settings.transform,
      resample: settings.resample,
      background: settings.preserveTransparency ? null : settings.background,
      trimStartMs: settings.trimStartMs,
      trimEndMs: settings.trimEndMs,
      onProgress: (p) =>
        hooks.onProgress?.({
          phase: 'transform',
          progress: 0.05 + p * 0.45,
          message: 'Compositing and transforming frames…',
        }),
      isCancelled: hooks.isCancelled,
    });
  } catch (error) {
    if (error instanceof MediaEngineCancelledError || error instanceof MediaEngineError) throw error;
    throw new MediaEngineError(
      'invalid',
      error instanceof Error ? error.message : 'The GIF could not be prepared for optimisation.',
    );
  }

  const base: GifParamSet = {
    paletteSize: settings.paletteSize,
    dither: settings.dither,
    paletteMode: settings.paletteMode,
    targetFps: settings.targetFps,
  };
  const candidates = job.autoTune ? buildGifLadder(base, clip.effectiveFps) : [base];

  let attempts = 0;
  let chosen: GifAttempt | null = null;
  let best: GifAttempt | null = null;

  for (let index = 0; index < candidates.length; index += 1) {
    assertNotCancelled(hooks);
    const params = candidates[index] as GifParamSet;
    const plan = planFps(clip.frames, params.targetFps);
    const frames = plan.sourceIndices.map((sourceIndex, k) => ({
      data: (clip.frames[sourceIndex] as { data: Uint8ClampedArray }).data,
      delayMs: plan.delaysMs[k] as number,
    }));

    const attemptStart = 0.5 + (0.48 * index) / candidates.length;
    const attemptSpan = 0.48 / candidates.length;
    const fpsLabel =
      params.targetFps === 0 ? 'original timing' : `${params.targetFps} FPS`;
    hooks.onProgress?.({
      phase: 'attempt',
      progress: attemptStart,
      message: `Optimising · ${params.paletteSize} colours · ${params.paletteMode} palette · ${fpsLabel}${params.dither ? ' · dither' : ''}`,
      attempt: index + 1,
      attempts: candidates.length,
    });

    const encoded = encodeGifFrames(frames, DISPLAY_SIZE, DISPLAY_SIZE, {
      paletteSize: params.paletteSize,
      dither: params.dither,
      paletteMode: params.paletteMode,
      loopCount: clip.loopCount,
      preserveTransparency: settings.preserveTransparency,
      onProgress: (done, total) =>
        hooks.onProgress?.({
          phase: 'encode',
          progress: attemptStart + (attemptSpan * done) / total,
          message: `Encoding frame ${done} of ${total}…`,
          attempt: index + 1,
          attempts: candidates.length,
        }),
      isCancelled: hooks.isCancelled,
    });
    attempts += 1;

    const attempt: GifAttempt = {
      bytes: encoded.bytes,
      params,
      frameCount: plan.sourceIndices.length,
      durationMs: plan.durationMs,
      effectiveFps: plan.effectiveFps,
      fpsReduced: plan.reduced,
      paletteCount: encoded.paletteCount,
    };
    if (!best || attempt.bytes.length < best.bytes.length) best = attempt;
    if (attempt.bytes.length <= targetBytes) {
      chosen = attempt;
      break;
    }
  }

  assertNotCancelled(hooks);
  const result = chosen ?? best;
  if (!result) throw new MediaEngineError('internal', 'No GIF output was produced.');

  const size = result.bytes.length;
  const targetMet = size <= targetBytes;
  const tradeoffs: string[] = [];
  let message: string | undefined;

  if (result.params.paletteSize < settings.paletteSize) {
    tradeoffs.push(`Palette reduced ${settings.paletteSize} → ${result.params.paletteSize} colours.`);
  }
  if (settings.paletteMode === 'per-frame' && result.params.paletteMode === 'global') {
    tradeoffs.push('Switched from per-frame palettes to one shared global palette.');
  }
  if (settings.dither && !result.params.dither) {
    tradeoffs.push('Dithering disabled to save space.');
  }
  if (result.fpsReduced && result.params.targetFps !== settings.targetFps) {
    const fromLabel =
      settings.targetFps === 0
        ? `original ${clip.effectiveFps.toFixed(1)} FPS`
        : `${settings.targetFps} FPS`;
    tradeoffs.push(
      `Frame rate reduced ${fromLabel} → ${result.params.targetFps} FPS (total duration preserved).`,
    );
  }

  if (!targetMet) {
    const fpsLabel =
      result.params.targetFps === 0 ? 'original timing' : `${result.params.targetFps} FPS`;
    message = `Could not reach ${formatBytes(targetBytes)} within the optimisation limits (smallest: ${formatBytes(size)} at ${result.params.paletteSize} colours, ${fpsLabel}). Trim the animation or reduce the frame rate manually.`;
  }

  const effective: EffectiveSettings = {
    resample: settings.resample,
    background: settings.background,
    paletteSize: result.params.paletteSize,
    paletteMode: result.params.paletteMode,
    dither: result.params.dither,
    targetFps: result.params.targetFps,
    effectiveFps: result.effectiveFps,
    trimStartMs: clip.trimStartMs,
    trimEndMs: clip.trimEndMs,
    preserveTransparency: settings.preserveTransparency,
  };

  const gif: GifOutputInfo = {
    frameCount: result.frameCount,
    durationMs: result.durationMs,
    loopCount: clip.loopCount,
    effectiveFps: result.effectiveFps,
    trimmed: clip.trimmed,
  };

  hooks.onProgress?.({ phase: 'encode', progress: 1, message: 'GIF optimized.' });

  return {
    kind: 'gif',
    mimeType: 'image/gif',
    bytes: result.bytes,
    size,
    width: DISPLAY_SIZE,
    height: DISPLAY_SIZE,
    passthrough: false,
    sourceSize: source.size,
    sourceWidth: clip.sourceWidth,
    sourceHeight: clip.sourceHeight,
    compressionRatio: compressionRatio(source.size, size),
    gif,
    targetBytes,
    targetMet,
    preset: job.preset,
    autoTune: job.autoTune,
    tradeoffs,
    ...(message ? { message } : {}),
    effective,
    attempts,
    elapsedMs: now() - start,
  };
}

export async function optimizeMedia(
  job: MediaJob,
  hooks: EngineHooks = {},
): Promise<MediaOptimizeResult> {
  if (job.kind === 'photo') return processPhoto(job, hooks);
  return processGif(job, hooks);
}

export type { OptimizationPreset };
