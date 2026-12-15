import { describe, expect, it } from 'vitest';
import {
  allocateUploads,
  createUploadJob,
  outputFileName,
  revokeStagedPreviews,
  stageFile,
  stageFiles,
  uploadOutputBlob,
  uploadOutputInfo,
  type StagedUpload,
} from '../../src/app/uploadQueue';
import type { ProbedMedia } from '../../src/domain/validation';
import type { MediaOptimizeResult } from '../../src/media/types';

function makeResult(size: number, kind: 'jpeg' | 'png' | 'gif' = 'png'): MediaOptimizeResult {
  return {
    kind,
    mimeType: kind === 'gif' ? 'image/gif' : kind === 'jpeg' ? 'image/jpeg' : 'image/png',
    bytes: new Uint8Array(size),
    size,
    width: 240,
    height: 240,
    passthrough: true,
    sourceSize: size,
    sourceWidth: 240,
    sourceHeight: 240,
    compressionRatio: 0,
    ...(kind === 'gif'
      ? { gif: { frameCount: 12, durationMs: 1000, loopCount: 0, effectiveFps: 12, trimmed: false } }
      : {}),
    targetBytes: 512 * 1024,
    targetMet: true,
    preset: 'balanced',
    autoTune: true,
    tradeoffs: [],
    effective: { resample: 'smooth', background: '#000000' },
    attempts: 1,
    elapsedMs: 5,
  };
}

function staged(id: string, overrides: Partial<StagedUpload> = {}): StagedUpload {
  const metadata: ProbedMedia = {
    kind: 'png',
    mimeType: 'image/png',
    size: 100,
    width: 240,
    height: 240,
  };
  return {
    id,
    file: new File(['x'], `${id}.png`, { type: 'image/png' }),
    previewUrl: null,
    name: id,
    stage: 'valid',
    issues: [],
    metadata,
    include: true,
    preset: 'balanced',
    process: { state: 'done', progress: 1, message: 'Optimised.' },
    result: makeResult(100),
    ...overrides,
  };
}

describe('allocateUploads', () => {
  it('allows everything when there is room', () => {
    const entries = [staged('a'), staged('b')];
    const allocation = allocateUploads(entries, 0, 0, 1000, 10);
    expect(allocation.allowed).toEqual(new Set(['a', 'b']));
    expect(allocation.issues.size).toBe(0);
    expect(allocation.totalBytes).toBe(200);
    expect(allocation.count).toBe(2);
  });

  it('uses the optimized output size, not the source size', () => {
    const entry = staged('big', {
      metadata: { kind: 'jpeg', mimeType: 'image/jpeg', size: 5_000_000, width: 1080, height: 1080 },
      result: makeResult(80_000, 'jpeg'),
    });
    const allocation = allocateUploads([entry], 0, 0, 1000_000, 10);
    expect(allocation.allowed).toEqual(new Set(['big']));
    expect(allocation.totalBytes).toBe(80_000);
  });

  it('skips invalid, excluded, unchecked and unprocessed entries', () => {
    const entries = [
      staged('ok'),
      staged('invalid', { stage: 'invalid', include: false, issues: ['bad'], result: undefined }),
      staged('excluded', { include: false }),
      staged('checking', { stage: 'checking', result: undefined }),
      staged('pending', { process: { state: 'processing', progress: 0.4, message: 'Working' }, result: undefined }),
      staged('failed', { process: { state: 'error', progress: 0, message: 'Failed' }, result: undefined }),
    ];
    const allocation = allocateUploads(entries, 0, 0, 1000, 10);
    expect(allocation.allowed).toEqual(new Set(['ok']));
    expect(allocation.count).toBe(1);
  });

  it('stops at the library item limit', () => {
    const entries = [staged('a'), staged('b'), staged('c')];
    const allocation = allocateUploads(entries, 0, 8, 10_000, 10);
    expect(allocation.allowed).toEqual(new Set(['a', 'b']));
    expect(allocation.issues.get('c')).toMatch(/Library limit reached \(10 items\)/);
    expect(allocation.count).toBe(2);
  });

  it('allocates remaining bytes in order and reports the shortfall', () => {
    const entries = [
      staged('a', { result: makeResult(300) }),
      staged('b', { result: makeResult(400) }),
      staged('c', { result: makeResult(50) }),
    ];
    const allocation = allocateUploads(entries, 500, 2, 1000, 10);
    expect(allocation.allowed).toEqual(new Set(['a', 'c']));
    expect(allocation.issues.get('b')).toMatch(/Not enough simulator storage/);
    expect(allocation.totalBytes).toBe(350);
    expect(allocation.count).toBe(2);
  });

  it('counts existing items and bytes against the budget', () => {
    const allocation = allocateUploads([staged('a')], 1000, 5, 1000, 10);
    expect(allocation.allowed.size).toBe(0);
    expect(allocation.totalBytes).toBe(0);
    expect(allocation.issues.get('a')).toMatch(/0 B free/);
  });
});

describe('stageFile', () => {
  it('marks unsupported files as invalid without throwing', async () => {
    const file = new File(['not an image'], 'notes.txt', { type: 'text/plain' });
    const entry = await stageFile(file);
    expect(entry.stage).toBe('invalid');
    expect(entry.include).toBe(false);
    expect(entry.name).toBe('notes');
    expect(entry.previewUrl).toBeNull();
    expect(entry.issues[0]).toMatch(/Unsupported file/);
    expect(entry.result).toBeUndefined();
    expect(entry.preset).toBe('balanced');
  });

  it('marks spoofed image files as invalid based on their bytes', async () => {
    const file = new File(['plain text'], 'spoof.png', { type: 'image/png' });
    const entry = await stageFile(file);
    expect(entry.stage).toBe('invalid');
    expect(entry.metadata).toBeUndefined();
    expect(entry.issues[0]).toMatch(/Unsupported file/);
  });

  it('reports empty files as invalid', async () => {
    const entry = await stageFile(new File([], 'empty.jpg', { type: 'image/jpeg' }));
    expect(entry.stage).toBe('invalid');
    expect(entry.issues[0]).toMatch(/empty/);
  });

  it('stages multiple files with unique ids', async () => {
    const entries = await stageFiles([
      new File(['a'], 'one.txt', { type: 'text/plain' }),
      new File(['b'], 'two.txt', { type: 'text/plain' }),
    ]);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.id).not.toBe(entries[1]?.id);
    expect(entries.map((entry) => entry.name)).toEqual(['one', 'two']);
  });
});

describe('upload job helpers', () => {
  it('builds a photo job with auto-tune and preservation enabled', () => {
    const entry = staged('photo', {
      metadata: { kind: 'jpeg', mimeType: 'image/jpeg', size: 4000, width: 1080, height: 1080 },
      result: undefined,
      file: new File(['abc'], 'photo.jpg', { type: 'image/jpeg' }),
    });
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const job = createUploadJob(entry, bytes);
    expect(job?.kind).toBe('photo');
    expect(job?.autoTune).toBe(true);
    expect(job?.preserveOriginal).toBe(true);
    expect(job?.preset).toBe('balanced');
    expect(job?.targetBytes).toBe(512 * 1024);
    // Source bytes are copied into a fresh buffer for worker transfer.
    bytes[0] = 99;
    expect(new Uint8Array(job?.bytes ?? new ArrayBuffer(0))[0]).toBe(1);
  });

  it('builds a GIF job with balanced GIF settings', () => {
    const entry = staged('anim', {
      metadata: {
        kind: 'gif',
        mimeType: 'image/gif',
        size: 900_000,
        width: 1080,
        height: 1080,
        gif: { frameCount: 48, durationMs: 3000, loopCount: 0 },
      },
      result: undefined,
    });
    const job = createUploadJob(entry, new Uint8Array([5, 6, 7]));
    expect(job?.kind).toBe('gif');
    if (job?.kind === 'gif') {
      expect(job.settings.paletteSize).toBe(128);
      expect(job.settings.paletteMode).toBe('per-frame');
      expect(job.settings.targetFps).toBe(0);
      expect(job.settings.preserveTransparency).toBe(true);
    }
  });

  it('returns null when metadata is missing', () => {
    const entry = staged('bad', { stage: 'invalid', metadata: undefined, result: undefined });
    expect(createUploadJob(entry, new Uint8Array([1]))).toBeNull();
  });

  it('maps output info and blobs for the gateway', () => {
    const result = makeResult(64, 'gif');
    const info = uploadOutputInfo(result);
    expect(info).toEqual({
      kind: 'gif',
      mimeType: 'image/gif',
      width: 240,
      height: 240,
      gif: { frameCount: 12, durationMs: 1000, loopCount: 0 },
    });
    const blob = uploadOutputBlob(result);
    expect(blob.type).toBe('image/gif');
    expect(blob.size).toBe(64);
  });

  it('rewrites file extensions to match the output kind', () => {
    expect(outputFileName('orbit-loop.png', 'jpeg')).toBe('orbit-loop.jpg');
    expect(outputFileName('dusk.ridge.jpg', 'jpeg')).toBe('dusk.ridge.jpg');
    expect(outputFileName('noext', 'gif')).toBe('noext.gif');
    expect(outputFileName('.hidden', 'png')).toBe('.hidden.png');
  });
});

describe('revokeStagedPreviews', () => {
  it('ignores entries without preview URLs', () => {
    expect(() => revokeStagedPreviews([staged('a'), staged('b', { previewUrl: 'blob:test/1' })])).not.toThrow();
  });
});
