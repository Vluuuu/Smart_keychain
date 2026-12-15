import {
  MAX_DECODED_MEMORY_BYTES,
  MAX_GIF_FRAMES,
  MAX_NAME_LENGTH,
  MAX_SOURCE_BYTES,
  MAX_SOURCE_DIMENSION,
  MIME_BY_KIND,
  OUTPUT_FRAME_BYTES,
} from './constants';
import { formatBytes } from './format';
import { parseGif } from './gif';
import type { GifInfo, MediaKind, MediaMimeType } from './types';

export type MediaValidationCode =
  | 'empty'
  | 'unsupported'
  | 'too_large'
  | 'unreadable'
  | 'corrupt_gif'
  | 'dimensions'
  | 'frames'
  | 'memory';

export class MediaValidationError extends Error {
  readonly code: MediaValidationCode;

  constructor(code: MediaValidationCode, message: string) {
    super(message);
    this.name = 'MediaValidationError';
    this.code = code;
  }
}

export interface ValidationIssue {
  code: MediaValidationCode;
  message: string;
}

export interface BasicFileCheck {
  ok: boolean;
  kind: MediaKind | null;
  mimeType: MediaMimeType | null;
  issues: ValidationIssue[];
}

export interface ProbedMedia {
  kind: MediaKind;
  mimeType: MediaMimeType;
  size: number;
  width: number;
  height: number;
  gif?: GifInfo;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** Detect the media kind from magic bytes. Extensions and MIME are not trusted. */
export function detectMediaKind(header: Uint8Array): MediaKind | null {
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return 'jpeg';
  }
  if (header.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((byte, i) => header[i] === byte)) {
    return 'png';
  }
  if (header.length >= 6) {
    const signature = String.fromCharCode(
      header[0] as number,
      header[1] as number,
      header[2] as number,
      header[3] as number,
      header[4] as number,
      header[5] as number,
    );
    if (signature === 'GIF87a' || signature === 'GIF89a') {
      return 'gif';
    }
  }
  return null;
}

/** Trim, collapse whitespace, strip control characters and bound to 40 characters. */
export function normalizeName(raw: string, fallback = 'Untitled'): string {
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

export function nameFromFileName(fileName: string): string {
  const withoutPath = fileName.split(/[\\/]/).pop() ?? fileName;
  const withoutExtension = withoutPath.replace(/\.[^.]+$/, '');
  return normalizeName(withoutExtension);
}

async function readHeader(file: Blob): Promise<Uint8Array> {
  const slice = file.slice(0, 16);
  return new Uint8Array(await slice.arrayBuffer());
}

/** Quick synchronous-after-read checks: emptiness, size, and signature. */
export async function checkFileBasics(file: File): Promise<BasicFileCheck> {
  const issues: ValidationIssue[] = [];

  if (file.size === 0) {
    issues.push({ code: 'empty', message: 'This file is empty.' });
  } else if (file.size > MAX_SOURCE_BYTES) {
    issues.push({
      code: 'too_large',
      message: `File is ${formatBytes(file.size)}. The source limit is ${formatBytes(MAX_SOURCE_BYTES)} per file.`,
    });
  }

  let kind: MediaKind | null = null;
  if (file.size > 0) {
    const header = await readHeader(file);
    kind = detectMediaKind(header);
    if (kind === null) {
      issues.push({
        code: 'unsupported',
        message: 'Unsupported file. Choose a JPG, PNG or animated GIF.',
      });
    }
  }

  return {
    ok: issues.length === 0 && kind !== null,
    kind,
    mimeType: kind ? MIME_BY_KIND[kind] : null,
    issues,
  };
}

async function loadImageFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Image decode failed.'));
    image.src = url;
  });
}

/**
 * Verify that the browser can decode the bitmap and return its intrinsic size.
 * `createImageBitmap` is preferred (off the main thread for most formats), with
 * an `<img>` fallback for browsers without it.
 */
async function decodeImageDimensions(blob: Blob): Promise<{ width: number; height: number }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      const dimensions = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return dimensions;
    } catch {
      // Fall through to the <img> decoder so error reporting stays consistent.
    }
  }

  if (typeof Image !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob);
    try {
      const image = await loadImageFromUrl(url);
      return { width: image.naturalWidth, height: image.naturalHeight };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  throw new Error('No image decoder is available.');
}

/**
 * Full probe used by the upload dialog:
 * basic checks → GIF structure parse (when applicable) → browser decode →
 * dimension bounds. Throws MediaValidationError with a user-facing message.
 */
export async function probeMedia(file: File): Promise<ProbedMedia> {
  const basics = await checkFileBasics(file);
  if (!basics.ok || basics.kind === null || basics.mimeType === null) {
    const first = basics.issues[0];
    throw new MediaValidationError(first?.code ?? 'unsupported', first?.message ?? 'Unsupported file.');
  }

  const { kind, mimeType } = basics;

  if (kind === 'gif') {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let parsed;
    try {
      parsed = parseGif(bytes);
    } catch (error) {
      throw new MediaValidationError(
        'corrupt_gif',
        error instanceof Error ? `GIF could not be read: ${error.message}` : 'GIF could not be read.',
      );
    }

    if (
      parsed.width > MAX_SOURCE_DIMENSION ||
      parsed.height > MAX_SOURCE_DIMENSION ||
      parsed.width < 1 ||
      parsed.height < 1
    ) {
      throw new MediaValidationError(
        'dimensions',
        `GIF dimensions ${parsed.width} × ${parsed.height} are outside the supported range (up to ${MAX_SOURCE_DIMENSION} px).`,
      );
    }

    if (parsed.frameCount > MAX_GIF_FRAMES) {
      throw new MediaValidationError(
        'frames',
        `GIF has ${parsed.frameCount} frames. The browser processing limit is ${MAX_GIF_FRAMES} frames.`,
      );
    }

    // Two source-sized compositing buffers plus one RGBA frame per output frame.
    const estimatedBytes =
      parsed.width * parsed.height * 4 * 2 + parsed.frameCount * OUTPUT_FRAME_BYTES;
    if (estimatedBytes > MAX_DECODED_MEMORY_BYTES) {
      throw new MediaValidationError(
        'memory',
        `Decoding this GIF needs about ${Math.ceil(estimatedBytes / (1024 * 1024))} MB of working memory (limit ${Math.round(MAX_DECODED_MEMORY_BYTES / (1024 * 1024))} MB). Use a smaller source or fewer frames.`,
      );
    }

    try {
      await decodeImageDimensions(file);
    } catch {
      throw new MediaValidationError('unreadable', 'The GIF could not be decoded by this browser.');
    }

    return {
      kind,
      mimeType,
      size: file.size,
      width: parsed.width,
      height: parsed.height,
      gif: {
        frameCount: parsed.frameCount,
        durationMs: parsed.durationMs,
        loopCount: parsed.loopCount,
      },
    };
  }

  let dimensions: { width: number; height: number };
  try {
    dimensions = await decodeImageDimensions(file);
  } catch {
    throw new MediaValidationError(
      'unreadable',
      'The image could not be decoded. The file may be corrupted or use an unsupported variant.',
    );
  }

  if (
    dimensions.width < 1 ||
    dimensions.height < 1 ||
    dimensions.width > MAX_SOURCE_DIMENSION ||
    dimensions.height > MAX_SOURCE_DIMENSION
  ) {
    throw new MediaValidationError(
      'dimensions',
      `Image dimensions ${dimensions.width} × ${dimensions.height} are outside the supported range (up to ${MAX_SOURCE_DIMENSION} px).`,
    );
  }

  return {
    kind,
    mimeType,
    size: file.size,
    width: dimensions.width,
    height: dimensions.height,
  };
}
