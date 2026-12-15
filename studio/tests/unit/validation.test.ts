import { describe, expect, it } from 'vitest';
import { MAX_FILE_BYTES, MAX_SOURCE_BYTES } from '../../src/domain/constants';
import {
  MediaValidationError,
  checkFileBasics,
  detectMediaKind,
  nameFromFileName,
  normalizeName,
  probeMedia,
} from '../../src/domain/validation';

function u16(value: number): number[] {
  return [value & 0xff, (value >> 8) & 0xff];
}

/** Structurally valid GIF with 1×1 frames and a loop extension. */
function tinyGif(width: number, height: number, frames: number): File {
  const bytes: number[] = [
    ...Array.from('GIF89a', (char) => char.charCodeAt(0)),
    ...u16(width),
    ...u16(height),
    0x80,
    0,
    0,
    0,
    0,
    0,
    255,
    255,
    255,
    0x21,
    0xff,
    0x0b,
    ...Array.from('NETSCAPE2.0', (char) => char.charCodeAt(0)),
    0x03,
    0x01,
    ...u16(0),
    0x00,
  ];
  for (let i = 0; i < frames; i += 1) {
    bytes.push(0x21, 0xf9, 0x04, 0x00, ...u16(2), 0, 0);
    bytes.push(0x2c, ...u16(0), ...u16(0), ...u16(1), ...u16(1), 0);
    bytes.push(0x02, 0x02, 0x44, 0x01, 0x00);
  }
  bytes.push(0x3b);
  return new File([new Uint8Array(bytes)], 'tiny.gif', { type: 'image/gif' });
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function makeFile(bytes: number[], name: string, type = 'application/octet-stream'): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

describe('detectMediaKind', () => {
  it('detects JPEG by magic bytes', () => {
    expect(detectMediaKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
  });

  it('detects PNG by its full signature', () => {
    expect(detectMediaKind(new Uint8Array([...PNG_SIGNATURE, 0x00]))).toBe('png');
    expect(detectMediaKind(new Uint8Array(PNG_SIGNATURE.slice(0, 7)))).toBeNull();
  });

  it('detects GIF87a and GIF89a only', () => {
    expect(detectMediaKind(new TextEncoder().encode('GIF87a....'))).toBe('gif');
    expect(detectMediaKind(new TextEncoder().encode('GIF89a....'))).toBe('gif');
    expect(detectMediaKind(new TextEncoder().encode('GIF99a....'))).toBeNull();
  });

  it('returns null for unknown content', () => {
    expect(detectMediaKind(new TextEncoder().encode('hello world'))).toBeNull();
    expect(detectMediaKind(new Uint8Array())).toBeNull();
  });
});

describe('name helpers', () => {
  it('normalizes whitespace, control characters and length', () => {
    expect(normalizeName('  Orbit   Loop  ')).toBe('Orbit Loop');
    expect(normalizeName('Line\nBreak')).toBe('Line Break');
    expect(normalizeName('   ')).toBe('Untitled');
    expect(normalizeName('x'.repeat(60))).toHaveLength(40);
  });

  it('derives names from file paths without extension', () => {
    expect(nameFromFileName('orbit-loop.gif')).toBe('orbit-loop');
    expect(nameFromFileName('C:\\Users\\me\\dusk.ridge.jpg')).toBe('dusk.ridge');
    expect(nameFromFileName('photo')).toBe('photo');
    expect(nameFromFileName('.png')).toBe('Untitled');
  });
});

describe('checkFileBasics', () => {
  it('rejects an empty file', async () => {
    const result = await checkFileBasics(makeFile([], 'empty.png', 'image/png'));
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.code).toBe('empty');
    expect(result.kind).toBeNull();
  });

  it('rejects files above the source limit', async () => {
    const big = new Uint8Array(MAX_SOURCE_BYTES + 1);
    big.set([0xff, 0xd8, 0xff]);
    const result = await checkFileBasics(new File([big], 'big.jpg', { type: 'image/jpeg' }));
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.code).toBe('too_large');
    expect(result.issues[0]?.message).toMatch(/source limit/);
    expect(result.kind).toBe('jpeg');
  });

  it('accepts sources above the 512 KB device limit so they can be optimized', async () => {
    const large = new Uint8Array(MAX_FILE_BYTES + 1);
    large.set([0xff, 0xd8, 0xff]);
    const result = await checkFileBasics(new File([large], 'large.jpg', { type: 'image/jpeg' }));
    expect(result.ok).toBe(true);
    expect(result.kind).toBe('jpeg');
  });

  it('rejects unsupported signatures regardless of extension', async () => {
    const result = await checkFileBasics(makeFile([1, 2, 3, 4], 'fake.png', 'image/png'));
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.code).toBe('unsupported');
    expect(result.kind).toBeNull();
  });

  it('accepts valid JPEG, PNG and GIF signatures', async () => {
    const jpeg = await checkFileBasics(makeFile([0xff, 0xd8, 0xff, 0xe0], 'a.jpg'));
    expect(jpeg).toMatchObject({ ok: true, kind: 'jpeg', mimeType: 'image/jpeg' });

    const png = await checkFileBasics(makeFile([...PNG_SIGNATURE, 0], 'a.png'));
    expect(png).toMatchObject({ ok: true, kind: 'png', mimeType: 'image/png' });

    const gif = await checkFileBasics(makeFile(Array.from(new TextEncoder().encode('GIF89a......')), 'a.gif'));
    expect(gif).toMatchObject({ ok: true, kind: 'gif', mimeType: 'image/gif' });
  });
});

describe('probeMedia', () => {
  it('reports empty files as a MediaValidationError', async () => {
    await expect(probeMedia(makeFile([], 'empty.png'))).rejects.toMatchObject({
      name: 'MediaValidationError',
      code: 'empty',
    });
  });

  it('reports unsupported files', async () => {
    await expect(probeMedia(makeFile([1, 2, 3], 'notes.txt', 'text/plain'))).rejects.toMatchObject({
      code: 'unsupported',
    });
  });

  it('reports structurally corrupt GIFs before decoding', async () => {
    const header = new TextEncoder().encode('GIF89a');
    const bytes = [...header, 0xf0, 0x00, 0xf0, 0x00, 0x00, 0x00, 0x00, 0x3b];
    await expect(probeMedia(makeFile(bytes, 'broken.gif', 'image/gif'))).rejects.toMatchObject({
      code: 'corrupt_gif',
    });
  });

  it('is an instance of MediaValidationError', async () => {
    const error = await probeMedia(makeFile([], 'empty.png')).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(MediaValidationError);
  });

  it('rejects GIFs above the browser frame limit before decoding', async () => {
    await expect(probeMedia(tinyGif(8, 8, 1201))).rejects.toMatchObject({
      code: 'frames',
    });
  });

  it('rejects GIFs whose decoded memory estimate exceeds the guardrail', async () => {
    await expect(probeMedia(tinyGif(4096, 4096, 875))).rejects.toMatchObject({
      code: 'memory',
    });
  });
});
