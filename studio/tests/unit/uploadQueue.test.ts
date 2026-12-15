import { describe, expect, it } from 'vitest';
import {
  allocateUploads,
  revokeStagedPreviews,
  stageFile,
  stageFiles,
  type StagedUpload,
} from '../../src/app/uploadQueue';
import type { ProbedMedia } from '../../src/domain/validation';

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

  it('skips invalid, excluded and unchecked entries', () => {
    const entries = [
      staged('ok'),
      staged('invalid', { stage: 'invalid', include: false, issues: ['bad'] }),
      staged('excluded', { include: false }),
      staged('checking', { stage: 'checking' }),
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
      staged('a', { metadata: { kind: 'png', mimeType: 'image/png', size: 300, width: 240, height: 240 } }),
      staged('b', { metadata: { kind: 'png', mimeType: 'image/png', size: 400, width: 240, height: 240 } }),
      staged('c', { metadata: { kind: 'png', mimeType: 'image/png', size: 50, width: 240, height: 240 } }),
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

describe('revokeStagedPreviews', () => {
  it('ignores entries without preview URLs', () => {
    expect(() => revokeStagedPreviews([staged('a'), staged('b', { previewUrl: 'blob:test/1' })])).not.toThrow();
  });
});
