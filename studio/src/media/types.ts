import type { EditTransform } from '../domain/imageOps';
import type { GifInfo, MediaKind, MediaMimeType } from '../domain/types';

export type OptimizationPreset = 'high' | 'balanced' | 'max-storage';
export type ResampleMode = 'smooth' | 'pixel';
export type GifPaletteMode = 'per-frame' | 'global';
export type GifTargetFps = 0 | 5 | 10 | 12 | 15 | 20;
export type GifPaletteSize = 16 | 32 | 64 | 128 | 256;
export type PhotoFormat = 'jpeg' | 'png';

export const FPS_OPTIONS: readonly { value: GifTargetFps; label: string }[] = [
  { value: 0, label: 'Original' },
  { value: 5, label: '5' },
  { value: 10, label: '10' },
  { value: 12, label: '12' },
  { value: 15, label: '15' },
  { value: 20, label: '20' },
];

export const PALETTE_OPTIONS: readonly { value: GifPaletteSize; label: string }[] = [
  { value: 256, label: '256' },
  { value: 128, label: '128' },
  { value: 64, label: '64' },
  { value: 32, label: '32' },
  { value: 16, label: '16' },
];

export const DEFAULT_BACKGROUND = '#000000';

export interface PhotoSettings {
  format: PhotoFormat;
  /** JPEG quality 0.4–1.0 (ignored for PNG). */
  quality: number;
  /** Flatten / letterbox colour for transparent or fitted areas. */
  background: string;
  /** PNG only: keep alpha instead of filling the background. */
  keepTransparency: boolean;
  resample: ResampleMode;
  transform: EditTransform;
}

export interface GifSettings {
  transform: EditTransform;
  resample: ResampleMode;
  trimStartMs: number;
  /** null = until the end of the animation. */
  trimEndMs: number | null;
  /** 0 = keep original frame timing. */
  targetFps: GifTargetFps;
  paletteSize: GifPaletteSize;
  dither: boolean;
  paletteMode: GifPaletteMode;
  /** Preserve the source's 1-bit transparency instead of flattening onto background. */
  preserveTransparency: boolean;
  background: string;
}

export interface PresetConfig {
  label: string;
  description: string;
  photoQuality: number;
  gifPaletteSize: GifPaletteSize;
  gifDither: boolean;
  gifPaletteMode: GifPaletteMode;
  gifTargetFps: GifTargetFps;
}

export const PRESET_CONFIG: Record<OptimizationPreset, PresetConfig> = {
  high: {
    label: 'High Quality',
    description: 'Largest palette, dithering and the highest JPEG quality. Frame timing stays untouched.',
    photoQuality: 0.92,
    gifPaletteSize: 256,
    gifDither: true,
    gifPaletteMode: 'per-frame',
    gifTargetFps: 0,
  },
  balanced: {
    label: 'Balanced',
    description: 'Moderate palette and JPEG quality. Good default for the 240 × 240 display.',
    photoQuality: 0.84,
    gifPaletteSize: 128,
    gifDither: false,
    gifPaletteMode: 'per-frame',
    gifTargetFps: 0,
  },
  'max-storage': {
    label: 'Maximum Storage',
    description: 'Smaller palette, shared global palette and a 12 FPS cap. Animation duration is preserved.',
    photoQuality: 0.68,
    gifPaletteSize: 64,
    gifDither: false,
    gifPaletteMode: 'global',
    gifTargetFps: 12,
  },
};

export const PRESET_ORDER: readonly OptimizationPreset[] = ['high', 'balanced', 'max-storage'];

export interface MediaSourceInfo {
  kind: MediaKind;
  name: string;
  size: number;
  width: number;
  height: number;
  gif?: GifInfo;
}

export interface PhotoJob {
  kind: 'photo';
  bytes: ArrayBuffer;
  source: MediaSourceInfo;
  sourceMime: MediaMimeType;
  preset: OptimizationPreset;
  autoTune: boolean;
  /** When true and the source already meets the device profile, keep original bytes. */
  preserveOriginal: boolean;
  settings: PhotoSettings;
  targetBytes: number;
}

export interface GifJob {
  kind: 'gif';
  bytes: ArrayBuffer;
  source: MediaSourceInfo;
  preset: OptimizationPreset;
  autoTune: boolean;
  preserveOriginal: boolean;
  settings: GifSettings;
  targetBytes: number;
}

export type MediaJob = PhotoJob | GifJob;

export type EnginePhase =
  | 'decode'
  | 'transform'
  | 'select'
  | 'quantize'
  | 'encode'
  | 'attempt';

export interface EngineProgress {
  phase: EnginePhase;
  /** 0..1 within the whole job. */
  progress: number;
  message: string;
  /** 1-based attempt counter while auto-tuning. */
  attempt?: number;
  attempts?: number;
}

export interface EffectiveSettings {
  resample: ResampleMode;
  background: string;
  // photo
  format?: PhotoFormat;
  quality?: number;
  keepTransparency?: boolean;
  // gif
  paletteSize?: number;
  paletteMode?: GifPaletteMode;
  dither?: boolean;
  targetFps?: GifTargetFps;
  effectiveFps?: number;
  trimStartMs?: number;
  trimEndMs?: number;
  preserveTransparency?: boolean;
}

export interface GifOutputInfo extends GifInfo {
  effectiveFps: number;
  trimmed: boolean;
}

export interface MediaOptimizeResult {
  kind: MediaKind;
  mimeType: MediaMimeType;
  bytes: Uint8Array;
  size: number;
  width: number;
  height: number;
  passthrough: boolean;
  sourceSize: number;
  sourceWidth: number;
  sourceHeight: number;
  /** Fraction smaller than the source (0.42 = 42% smaller); negative if it grew. */
  compressionRatio: number;
  gif?: GifOutputInfo;
  targetBytes: number;
  targetMet: boolean;
  preset: OptimizationPreset;
  autoTune: boolean;
  tradeoffs: string[];
  message?: string;
  effective: EffectiveSettings;
  attempts: number;
  elapsedMs: number;
}

export interface MediaEngineFailure {
  code: 'invalid' | 'too_large' | 'memory' | 'corrupt' | 'unsupported' | 'target_unreachable' | 'cancelled' | 'internal';
  message: string;
}

export class MediaEngineError extends Error {
  readonly code: MediaEngineFailure['code'];

  constructor(code: MediaEngineFailure['code'], message: string) {
    super(message);
    this.name = 'MediaEngineError';
    this.code = code;
  }
}

export class MediaEngineCancelledError extends Error {
  constructor(message = 'Processing was cancelled.') {
    super(message);
    this.name = 'MediaEngineCancelledError';
  }
}

export function presetPhotoSettings(
  source: MediaSourceInfo,
  preset: OptimizationPreset,
  transform: EditTransform,
): PhotoSettings {
  const config = PRESET_CONFIG[preset];
  return {
    format: source.kind === 'png' ? 'png' : 'jpeg',
    quality: config.photoQuality,
    background: DEFAULT_BACKGROUND,
    keepTransparency: source.kind === 'png',
    resample: 'smooth',
    transform,
  };
}

export function presetGifSettings(transform: EditTransform): GifSettings {
  return {
    transform,
    resample: 'smooth',
    trimStartMs: 0,
    trimEndMs: null,
    targetFps: 0,
    paletteSize: PRESET_CONFIG.balanced.gifPaletteSize,
    dither: PRESET_CONFIG.balanced.gifDither,
    paletteMode: PRESET_CONFIG.balanced.gifPaletteMode,
    preserveTransparency: true,
    background: DEFAULT_BACKGROUND,
  };
}

export function applyPresetToPhotoSettings(
  settings: PhotoSettings,
  preset: OptimizationPreset,
): PhotoSettings {
  return { ...settings, quality: PRESET_CONFIG[preset].photoQuality };
}

export function applyPresetToGifSettings(
  settings: GifSettings,
  preset: OptimizationPreset,
): GifSettings {
  const config = PRESET_CONFIG[preset];
  return {
    ...settings,
    paletteSize: config.gifPaletteSize,
    dither: config.gifDither,
    paletteMode: config.gifPaletteMode,
    targetFps: config.gifTargetFps,
  };
}
