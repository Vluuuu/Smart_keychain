import {
  EXTENSION_BY_KIND,
  MAX_FILE_BYTES,
  MAX_MEDIA_ITEMS,
  MAX_TOTAL_BYTES,
} from '../domain/constants';
import { formatBytes } from '../domain/format';
import { DEFAULT_EDIT_TRANSFORM } from '../domain/imageOps';
import {
  MediaValidationError,
  nameFromFileName,
  probeMedia,
  type ProbedMedia,
} from '../domain/validation';
import { createGifJob, createPhotoJob, defaultGifSettings, defaultPhotoSettings } from '../media/jobs';
import type {
  GifInfo,
  MediaKind,
  MediaMimeType,
} from '../domain/types';
import type {
  MediaJob,
  MediaOptimizeResult,
  OptimizationPreset,
} from '../media/types';

export type UploadStage = 'checking' | 'valid' | 'invalid';
export type UploadProcessState = 'idle' | 'processing' | 'done' | 'error' | 'cancelled';

export interface UploadProcess {
  state: UploadProcessState;
  /** 0..1 while processing. */
  progress: number;
  message: string;
  error?: string;
}

export interface StagedUpload {
  id: string;
  file: File;
  previewUrl: string | null;
  name: string;
  stage: UploadStage;
  issues: string[];
  metadata?: ProbedMedia;
  include: boolean;
  /** Optimization preset used for the automatic upload pass. */
  preset: OptimizationPreset;
  process: UploadProcess;
  /** Optimized 240 × 240 output; undefined until processing succeeds. */
  result?: MediaOptimizeResult;
}

export interface QuotaAllocation {
  /** Ids of processed + included entries that fit. */
  allowed: Set<string>;
  /** Quota issues keyed by staged id (only for entries that did not fit). */
  issues: Map<string, string>;
  /** Sum of optimized output bytes that will be added. */
  totalBytes: number;
  /** Number of entries that will be added. */
  count: number;
}

/** Default preset for uploads: Balanced quality with auto-tuning to the 512 KB limit. */
export const UPLOAD_PRESET: OptimizationPreset = 'balanced';

export function idleProcess(): UploadProcess {
  return { state: 'idle', progress: 0, message: 'Waiting to optimise…' };
}

let sequence = 0;

function nextStagedId(): string {
  sequence += 1;
  return `staged-${Date.now().toString(36)}-${sequence}`;
}

/**
 * Allocate remaining simulator storage across processed, included entries in
 * list order using their optimized output size. Entries that do not fit are
 * excluded from the count but stay visible so the user can uncheck something
 * else to make room.
 */
export function allocateUploads(
  entries: readonly StagedUpload[],
  existingBytes: number,
  existingCount: number,
  budgetBytes: number = MAX_TOTAL_BYTES,
  maxItems: number = MAX_MEDIA_ITEMS,
): QuotaAllocation {
  const allowed = new Set<string>();
  const issues = new Map<string, string>();
  let bytes = existingBytes;
  let count = existingCount;
  let addedBytes = 0;
  let addedCount = 0;

  for (const entry of entries) {
    if (entry.stage !== 'valid' || !entry.include || !entry.metadata || !entry.result) continue;

    if (count >= maxItems) {
      issues.set(entry.id, `Library limit reached (${maxItems} items).`);
      continue;
    }

    const size = entry.result.size;
    if (bytes + size > budgetBytes) {
      const free = Math.max(0, budgetBytes - bytes);
      issues.set(
        entry.id,
        `Not enough simulator storage. ${formatBytes(free)} free, this file needs ${formatBytes(size)}.`,
      );
      continue;
    }

    allowed.add(entry.id);
    bytes += size;
    count += 1;
    addedBytes += size;
    addedCount += 1;
  }

  return { allowed, issues, totalBytes: addedBytes, count: addedCount };
}

/**
 * Probe a single dropped/selected file and build its staged entry.
 * Never throws: failures become an `invalid` entry with a readable reason.
 */
export async function stageFile(file: File): Promise<StagedUpload> {
  const id = nextStagedId();
  const looksLikeImage = file.type.startsWith('image/');
  let previewUrl: string | null = null;
  if (looksLikeImage && typeof URL.createObjectURL === 'function') {
    try {
      previewUrl = URL.createObjectURL(file);
    } catch {
      previewUrl = null;
    }
  }

  try {
    const metadata = await probeMedia(file);
    return {
      id,
      file,
      previewUrl,
      name: nameFromFileName(file.name),
      stage: 'valid',
      issues: [],
      metadata,
      include: true,
      preset: UPLOAD_PRESET,
      process: idleProcess(),
    };
  } catch (error) {
    const message =
      error instanceof MediaValidationError
        ? error.message
        : 'This file could not be checked. It may be corrupted or unreadable.';
    return {
      id,
      file,
      previewUrl,
      name: nameFromFileName(file.name),
      stage: 'invalid',
      issues: [message],
      include: false,
      preset: UPLOAD_PRESET,
      process: { state: 'idle', progress: 0, message: 'Not processed' },
    };
  }
}

export function stageFiles(files: readonly File[]): Promise<StagedUpload[]> {
  return Promise.all(files.map((file) => stageFile(file)));
}

/**
 * Build the optimization job for a staged entry. Source bytes are copied into
 * a fresh ArrayBuffer so the worker can take ownership without detaching the
 * caller's buffer.
 */
export function createUploadJob(
  entry: StagedUpload,
  bytes: Uint8Array,
  targetBytes: number = MAX_FILE_BYTES,
): MediaJob | null {
  if (!entry.metadata) return null;
  const source = { ...entry.metadata, name: entry.name || entry.file.name };
  const transform = DEFAULT_EDIT_TRANSFORM;
  if (source.kind === 'gif') {
    return createGifJob({
      bytes,
      source,
      preset: entry.preset,
      autoTune: true,
      preserveOriginal: true,
      settings: defaultGifSettings(entry.preset, transform),
      targetBytes,
    });
  }
  return createPhotoJob({
    bytes,
    source,
    preset: entry.preset,
    autoTune: true,
    preserveOriginal: true,
    settings: defaultPhotoSettings(source, entry.preset, transform),
    targetBytes,
  });
}

/** Device metadata for the optimized output (kind/mime may change, e.g. PNG → JPEG). */
export function uploadOutputInfo(result: MediaOptimizeResult): {
  kind: MediaKind;
  mimeType: MediaMimeType;
  width: number;
  height: number;
  gif?: GifInfo;
} {
  return {
    kind: result.kind,
    mimeType: result.mimeType,
    width: result.width,
    height: result.height,
    ...(result.gif
      ? {
          gif: {
            frameCount: result.gif.frameCount,
            durationMs: result.gif.durationMs,
            loopCount: result.gif.loopCount,
          },
        }
      : {}),
  };
}

/** Output bytes as a Blob ready for the simulator gateway. */
export function uploadOutputBlob(result: MediaOptimizeResult): Blob {
  const copy = new Uint8Array(result.bytes.byteLength);
  copy.set(result.bytes);
  return new Blob([copy.buffer], { type: result.mimeType });
}

/** Replace the file extension with the one matching the output kind. */
export function outputFileName(fileName: string, kind: MediaKind): string {
  const match = /^(.+)\.[^./\\]+$/.exec(fileName.trim());
  const base = match?.[1]?.trim() || fileName.trim() || 'Untitled';
  return `${base}.${EXTENSION_BY_KIND[kind]}`;
}

export function revokeStagedPreviews(entries: readonly StagedUpload[]): void {
  if (typeof URL.revokeObjectURL !== 'function') return;
  for (const entry of entries) {
    if (entry.previewUrl) {
      try {
        URL.revokeObjectURL(entry.previewUrl);
      } catch {
        // Ignore already-revoked URLs.
      }
    }
  }
}
