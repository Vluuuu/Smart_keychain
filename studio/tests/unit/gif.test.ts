import { describe, expect, it } from 'vitest';
import { GifParseError, parseGif } from '../../src/domain/gif';

function ascii(text: string): number[] {
  return Array.from(text, (char) => char.charCodeAt(0));
}

function u16(value: number): number[] {
  return [value & 0xff, (value >> 8) & 0xff];
}

interface GifOptions {
  version?: 'GIF87a' | 'GIF89a';
  width?: number;
  height?: number;
  frames?: number;
  delayCs?: number;
  loopCount?: number | null;
  includeTrailer?: boolean;
}

/** Build a structurally valid GIF stream (tiny placeholder LZW blocks). */
function buildGif(options: GifOptions = {}): Uint8Array {
  const {
    version = 'GIF89a',
    width = 240,
    height = 240,
    frames = 1,
    delayCs = 10,
    loopCount = 0,
    includeTrailer = true,
  } = options;

  const bytes: number[] = [
    ...ascii(version),
    ...u16(width),
    ...u16(height),
    0x80, // global colour table flag, 2 entries
    0x00,
    0x00,
    ...new Array<number>(6).fill(0),
  ];

  if (loopCount !== null) {
    bytes.push(
      0x21,
      0xff,
      0x0b,
      ...ascii('NETSCAPE2.0'),
      0x03,
      0x01,
      ...u16(loopCount),
      0x00,
    );
  }

  for (let index = 0; index < frames; index += 1) {
    // Graphic control extension: delay in hundredths of a second.
    bytes.push(0x21, 0xf9, 0x04, 0x00, ...u16(delayCs), 0x00, 0x00);
    // Image descriptor + LZW minimum code size + one data sub-block.
    bytes.push(
      0x2c,
      ...u16(0),
      ...u16(0),
      ...u16(width),
      ...u16(height),
      0x00,
      0x02,
      0x02,
      0x44,
      0x01,
      0x00,
    );
  }

  if (includeTrailer) bytes.push(0x3b);
  return new Uint8Array(bytes);
}

function parseError(bytes: Uint8Array): GifParseError {
  try {
    parseGif(bytes);
  } catch (error) {
    if (error instanceof GifParseError) return error;
    throw error;
  }
  throw new Error('Expected parseGif to throw.');
}

describe('parseGif', () => {
  it('parses a single-frame GIF89a without loop extension', () => {
    const parsed = parseGif(buildGif({ loopCount: null, delayCs: 25 }));
    expect(parsed.version).toBe('GIF89a');
    expect(parsed.width).toBe(240);
    expect(parsed.height).toBe(240);
    expect(parsed.frameCount).toBe(1);
    expect(parsed.durationMs).toBe(250);
    expect(parsed.loopCount).toBeNull();
  });

  it('accepts GIF87a and reads non-square dimensions', () => {
    const parsed = parseGif(buildGif({ version: 'GIF87a', width: 320, height: 180, loopCount: null }));
    expect(parsed.version).toBe('GIF87a');
    expect(parsed.width).toBe(320);
    expect(parsed.height).toBe(180);
  });

  it('sums frame delays and reads the NETSCAPE loop count', () => {
    const parsed = parseGif(buildGif({ frames: 16, delayCs: 9, loopCount: 0 }));
    expect(parsed.frameCount).toBe(16);
    expect(parsed.durationMs).toBe(1440);
    expect(parsed.loopCount).toBe(0);
  });

  it('reads a finite loop count', () => {
    const parsed = parseGif(buildGif({ frames: 2, loopCount: 3 }));
    expect(parsed.loopCount).toBe(3);
  });

  it('rejects data that is too short', () => {
    expect(() => parseGif(new Uint8Array([0x47, 0x49, 0x46]))).toThrow(GifParseError);
  });

  it('rejects a non-GIF signature', () => {
    const bytes = buildGif();
    bytes[3] = 0x39;
    expect(parseError(bytes).message).toMatch(/GIF87a or GIF89a/);
  });

  it('rejects zero dimensions', () => {
    expect(parseError(buildGif({ width: 0 })).message).toMatch(/dimensions are invalid/);
  });

  it('rejects a truncated global colour table', () => {
    const bytes = buildGif().slice(0, 16);
    expect(() => parseGif(bytes)).toThrow(GifParseError);
  });

  it('rejects a stream without a trailer', () => {
    const bytes = buildGif({ includeTrailer: false });
    expect(parseError(bytes).message).toMatch(/trailer/);
  });

  it('rejects a GIF with no image frames', () => {
    const bytes = new Uint8Array([
      ...ascii('GIF89a'),
      ...u16(240),
      ...u16(240),
      0x00,
      0x00,
      0x00,
      0x3b,
    ]);
    expect(parseError(bytes).message).toMatch(/no image frames/);
  });

  it('rejects a truncated image data sub-block', () => {
    const full = buildGif();
    // Cut inside the image sub-block, before its terminator and trailer.
    const truncated = full.slice(0, full.length - 4);
    expect(parseError(truncated).message).toMatch(/truncated/);
  });

  it('rejects an unexpected block introducer', () => {
    const full = buildGif({ includeTrailer: false });
    const bytes = new Uint8Array([...full, 0x99, 0x3b]);
    expect(parseError(bytes).message).toMatch(/Unexpected block/);
  });
});
