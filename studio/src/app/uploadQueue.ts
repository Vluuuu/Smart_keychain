import { MAX_MEDIA_ITEMS, MAX_TOTAL_BYTES } from '../domain/constants';
import { formatBytes } from '../domain/format';
import {
  MediaValidationError,
  nameFromFileName,
  probeMedia,
  type ProbedMedia,
} from '../domain/validation';

export type UploadStage = 'checking' | 'valid' | 'invalid';

export interface StagedUpload {
  id: string;
  file: File;
  previewUrl: string | null;
  name: string;
  stage: UploadStage;
  issues: string[];
  metadata?: ProbedMedia;
  include: boolean;
}

export interface QuotaAllocation {
  /** Ids of valid + included entries that fit. */
  allowed: Set<string>;
  /** Quota issues keyed by staged id (only for entries that did not fit). */
  issues: Map<string, string>;
  /** Sum of bytes that will be added. */
  totalBytes: number;
  /** Number of entries that will be added. */
  count: number;
}

let sequence = 0;

function nextStagedId(): string {
  sequence += 1;
  return `staged-${Date.now().toString(36)}-${sequence}`;
}

/**
 * Allocate remaining simulator storage across valid, included entries in list
 * order. Entries that do not fit are excluded from the count but stay visible
 * so the user can uncheck something else to make room.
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
    if (entry.stage !== 'valid' || !entry.include || !entry.metadata) continue;

    if (count >= maxItems) {
      issues.set(entry.id, `Library limit reached (${maxItems} items).`);
      continue;
    }

    const size = entry.metadata.size;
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
    };
  }
}

export function stageFiles(files: readonly File[]): Promise<StagedUpload[]> {
  return Promise.all(files.map((file) => stageFile(file)));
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
