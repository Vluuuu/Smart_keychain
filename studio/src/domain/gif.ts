import type { GifInfo } from './types';

export class GifParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GifParseError';
  }
}

export interface ParsedGif extends GifInfo {
  version: 'GIF87a' | 'GIF89a';
  width: number;
  height: number;
}

const MAX_SUB_BLOCKS = 200_000;
const MAX_FRAMES = 5_000;

function readU8(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset >= bytes.length) {
    throw new GifParseError('GIF data is truncated.');
  }
  return bytes[offset] as number;
}

function readU16(bytes: Uint8Array, offset: number): number {
  return readU8(bytes, offset) | (readU8(bytes, offset + 1) << 8);
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += String.fromCharCode(readU8(bytes, offset + i));
  }
  return result;
}

/** Skip a chain of GIF data sub-blocks; returns the offset after the 0x00 terminator. */
function skipSubBlocks(bytes: Uint8Array, start: number): number {
  let pos = start;
  for (let guard = 0; guard < MAX_SUB_BLOCKS; guard += 1) {
    const size = readU8(bytes, pos);
    pos += 1;
    if (size === 0) return pos;
    if (pos + size > bytes.length) {
      throw new GifParseError('GIF data block is truncated.');
    }
    pos += size;
  }
  throw new GifParseError('GIF contains too many data blocks.');
}

/**
 * Parse the structural metadata of a GIF87a/GIF89a stream without decoding
 * pixels. Validates signature, logical screen descriptor, block framing,
 * trailer, frame count, total delay and NETSCAPE/ANIMEXTS loop count.
 */
export function parseGif(bytes: Uint8Array): ParsedGif {
  if (bytes.length < 14) {
    throw new GifParseError('GIF data is too short.');
  }

  const signature = readAscii(bytes, 0, 6);
  if (signature !== 'GIF87a' && signature !== 'GIF89a') {
    throw new GifParseError('Not a GIF87a or GIF89a file.');
  }

  const width = readU16(bytes, 6);
  const height = readU16(bytes, 8);
  if (width === 0 || height === 0) {
    throw new GifParseError('GIF screen dimensions are invalid.');
  }

  const packed = readU8(bytes, 10);
  let pos = 13;

  if ((packed & 0x80) !== 0) {
    const globalColorTableBytes = 3 * (1 << ((packed & 0x07) + 1));
    pos += globalColorTableBytes;
    if (pos > bytes.length) {
      throw new GifParseError('GIF global colour table is truncated.');
    }
  }

  let frameCount = 0;
  let durationCs = 0;
  let pendingDelayCs = 0;
  let loopCount: number | null = null;
  let sawTrailer = false;

  while (pos < bytes.length) {
    const introducer = readU8(bytes, pos);
    pos += 1;

    if (introducer === 0x3b) {
      sawTrailer = true;
      break;
    }

    if (introducer === 0x21) {
      const label = readU8(bytes, pos);
      pos += 1;

      if (label === 0xf9) {
        // Graphic Control Extension.
        const blockSize = readU8(bytes, pos);
        if (blockSize < 4) {
          throw new GifParseError('GIF graphic control block is malformed.');
        }
        // packed byte at pos + 1 carries disposal/transparency flags; we keep
        // them in the file untouched and only need the frame delay here.
        pendingDelayCs = readU16(bytes, pos + 2);
        pos = skipSubBlocks(bytes, pos + 1 + blockSize);
      } else if (label === 0xff) {
        // Application Extension.
        const blockSize = readU8(bytes, pos);
        if (pos + 1 + blockSize > bytes.length) {
          throw new GifParseError('GIF application block is truncated.');
        }
        const appId = blockSize >= 11 ? readAscii(bytes, pos + 1, 11) : '';
        const dataStart = pos + 1 + blockSize;

        if (appId === 'NETSCAPE2.0' || appId === 'ANIMEXTS1.0') {
          let cursor = dataStart;
          for (let guard = 0; guard < MAX_SUB_BLOCKS; guard += 1) {
            const subSize = readU8(bytes, cursor);
            cursor += 1;
            if (subSize === 0) break;
            if (cursor + subSize > bytes.length) {
              throw new GifParseError('GIF loop block is truncated.');
            }
            if (subSize >= 3 && readU8(bytes, cursor) === 0x01) {
              loopCount = readU16(bytes, cursor + 1);
            }
            cursor += subSize;
          }
          pos = cursor;
        } else {
          pos = skipSubBlocks(bytes, dataStart);
        }
      } else {
        // Comment, plain text and unknown extensions are skipped generically.
        pos = skipSubBlocks(bytes, pos);
      }
      continue;
    }

    if (introducer === 0x2c) {
      // Image descriptor: 9 bytes (left, top, width, height, packed).
      if (pos + 9 > bytes.length) {
        throw new GifParseError('GIF image descriptor is truncated.');
      }
      const imagePacked = readU8(bytes, pos + 8);
      pos += 9;
      if ((imagePacked & 0x80) !== 0) {
        pos += 3 * (1 << ((imagePacked & 0x07) + 1));
      }
      if (pos >= bytes.length) {
        throw new GifParseError('GIF image data is truncated.');
      }
      pos += 1; // LZW minimum code size.
      pos = skipSubBlocks(bytes, pos);
      frameCount += 1;
      durationCs += pendingDelayCs;
      pendingDelayCs = 0;
      if (frameCount > MAX_FRAMES) {
        throw new GifParseError('GIF contains too many frames.');
      }
      continue;
    }

    throw new GifParseError('Unexpected block in GIF stream.');
  }

  if (!sawTrailer) {
    throw new GifParseError('GIF is missing its trailer (file may be truncated).');
  }
  if (frameCount === 0) {
    throw new GifParseError('GIF contains no image frames.');
  }

  return {
    version: signature,
    width,
    height,
    frameCount,
    durationMs: durationCs * 10,
    loopCount,
  };
}
