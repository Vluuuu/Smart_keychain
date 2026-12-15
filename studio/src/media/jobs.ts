import { MAX_FILE_BYTES, MIME_BY_KIND } from '../domain/constants';
import { DEFAULT_EDIT_TRANSFORM, type EditTransform } from '../domain/imageOps';
import {
  DEFAULT_BACKGROUND,
  PRESET_CONFIG,
  applyPresetToGifSettings,
  applyPresetToPhotoSettings,
  presetGifSettings,
  presetPhotoSettings,
  type GifJob,
  type GifPaletteSize,
  type GifSettings,
  type GifTargetFps,
  type MediaSourceInfo,
  type OptimizationPreset,
  type PhotoJob,
  type PhotoSettings,
} from './types';

/** Copy bytes into a fresh ArrayBuffer so the worker can take ownership safely. */
export function freshBytes(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function defaultPhotoSettings(
  source: MediaSourceInfo,
  preset: OptimizationPreset,
  transform: EditTransform = DEFAULT_EDIT_TRANSFORM,
): PhotoSettings {
  return presetPhotoSettings(source, preset, transform);
}

export function defaultGifSettings(
  preset: OptimizationPreset,
  transform: EditTransform = DEFAULT_EDIT_TRANSFORM,
): GifSettings {
  return applyPresetToGifSettings(presetGifSettings(transform), preset);
}

export function withPhotoPreset(
  settings: PhotoSettings,
  preset: OptimizationPreset,
): PhotoSettings {
  return applyPresetToPhotoSettings(settings, preset);
}

export function withGifPreset(settings: GifSettings, preset: OptimizationPreset): GifSettings {
  return applyPresetToGifSettings(settings, preset);
}

const VALID_FPS: readonly number[] = [0, 5, 10, 12, 15, 20];
const VALID_PALETTE: readonly number[] = [16, 32, 64, 128, 256];

export function sanitizePhotoSettings(settings: PhotoSettings): PhotoSettings {
  return {
    ...settings,
    format: settings.format === 'png' ? 'png' : 'jpeg',
    quality: Math.min(1, Math.max(0.4, settings.quality)),
    background: /^#[0-9a-fA-F]{6}$/.test(settings.background)
      ? settings.background
      : DEFAULT_BACKGROUND,
    keepTransparency: Boolean(settings.keepTransparency),
    resample: settings.resample === 'pixel' ? 'pixel' : 'smooth',
  };
}

export function sanitizeGifSettings(settings: GifSettings, durationMs: number): GifSettings {
  const total = Math.max(0, Math.round(durationMs));
  const start = Math.min(Math.max(0, Math.round(settings.trimStartMs)), Math.max(0, total - 10));
  const end =
    settings.trimEndMs === null
      ? null
      : Math.min(Math.max(start + 10, Math.round(settings.trimEndMs)), Math.max(10, total));
  const targetFps = (VALID_FPS.includes(settings.targetFps) ? settings.targetFps : 0) as GifTargetFps;
  const paletteSize = (
    VALID_PALETTE.includes(settings.paletteSize) ? settings.paletteSize : 128
  ) as GifPaletteSize;
  return {
    ...settings,
    trimStartMs: total > 0 ? Math.min(start, Math.max(0, total - 10)) : 0,
    trimEndMs: end !== null && total > 0 ? Math.min(end, total) : null,
    targetFps,
    paletteSize,
    background: /^#[0-9a-fA-F]{6}$/.test(settings.background)
      ? settings.background
      : DEFAULT_BACKGROUND,
    preserveTransparency: Boolean(settings.preserveTransparency),
    resample: settings.resample === 'pixel' ? 'pixel' : 'smooth',
  };
}

export interface PhotoJobParams {
  bytes: Uint8Array;
  source: MediaSourceInfo;
  preset: OptimizationPreset;
  autoTune: boolean;
  preserveOriginal: boolean;
  settings: PhotoSettings;
  targetBytes?: number;
}

export function createPhotoJob(params: PhotoJobParams): PhotoJob {
  return {
    kind: 'photo',
    bytes: freshBytes(params.bytes),
    source: params.source,
    sourceMime: MIME_BY_KIND[params.source.kind === 'png' ? 'png' : 'jpeg'],
    preset: params.preset,
    autoTune: params.autoTune,
    preserveOriginal: params.preserveOriginal,
    settings: sanitizePhotoSettings(params.settings),
    targetBytes: params.targetBytes ?? MAX_FILE_BYTES,
  };
}

export interface GifJobParams {
  bytes: Uint8Array;
  source: MediaSourceInfo;
  preset: OptimizationPreset;
  autoTune: boolean;
  preserveOriginal: boolean;
  settings: GifSettings;
  targetBytes?: number;
}

export function createGifJob(params: GifJobParams): GifJob {
  const durationMs = params.source.gif?.durationMs ?? 0;
  return {
    kind: 'gif',
    bytes: freshBytes(params.bytes),
    source: params.source,
    preset: params.preset,
    autoTune: params.autoTune,
    preserveOriginal: params.preserveOriginal,
    settings: sanitizeGifSettings(params.settings, durationMs),
    targetBytes: params.targetBytes ?? MAX_FILE_BYTES,
  };
}

/** Effective default quality for a preset (used by UI sliders). */
export function presetPhotoQuality(preset: OptimizationPreset): number {
  return PRESET_CONFIG[preset].photoQuality;
}
