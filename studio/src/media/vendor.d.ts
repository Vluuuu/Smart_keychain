/**
 * Minimal ambient declarations for the two zero-dependency GIF libraries.
 * Both packages ship without TypeScript types.
 */
declare module 'gifenc' {
  export interface QuantizeOptions {
    format?: 'rgb565' | 'rgb444' | 'rgba4444';
    oneBitAlpha?: boolean | number;
    clearAlpha?: boolean;
    clearAlphaThreshold?: number;
    clearAlphaColor?: number;
  }

  export type Palette = number[][];

  export interface WriteFrameOptions {
    palette?: Palette | null;
    first?: boolean;
    transparent?: boolean;
    transparentIndex?: number;
    delay?: number;
    repeat?: number;
    dispose?: number;
    colorDepth?: number;
  }

  export interface GifEncoderInstance {
    writeFrame(index: Uint8Array, width: number, height: number, opts?: WriteFrameOptions): void;
    finish(): void;
    bytes(): Uint8Array;
    bytesView(): Uint8Array;
    reset(): void;
  }

  export function GIFEncoder(opts?: { auto?: boolean; initialCapacity?: number }): GifEncoderInstance;
  export function quantize(
    rgba: Uint8Array | Uint8ClampedArray,
    maxColors: number,
    opts?: QuantizeOptions,
  ): Palette;
  export function applyPalette(
    rgba: Uint8Array | Uint8ClampedArray,
    palette: Palette,
    format?: 'rgb565' | 'rgb444' | 'rgba4444',
  ): Uint8Array;
  export function nearestColorIndex(palette: Palette, pixel: number[]): number;
  export function nearestColor(palette: Palette, pixel: number[]): number[];

  const _default: typeof GIFEncoder;
  export default _default;
}

declare module 'omggif' {
  export interface GifFrameInfo {
    x: number;
    y: number;
    width: number;
    height: number;
    has_local_palette: boolean;
    palette_offset: number;
    palette_size: number;
    data_offset: number;
    data_length: number;
    transparent_index: number | null;
    interlaced: boolean;
    delay: number;
    disposal: number;
  }

  export class GifReader {
    constructor(buf: Uint8Array | number[]);
    width: number;
    height: number;
    numFrames(): number;
    loopCount(): number | null;
    frameInfo(i: number): GifFrameInfo;
    decodeAndBlitFrameRGBA(i: number, pixels: Uint8Array | Uint8ClampedArray | number[]): void;
  }

  export interface GifWriterOptions {
    palette?: number[] | null;
    loop?: number | null;
    background?: number;
  }

  export interface GifFrameOptions {
    palette?: number[] | null;
    delay?: number;
    disposal?: number;
    /** Transparent colour index within the frame's active palette. */
    transparent?: number | null;
  }

  export class GifWriter {
    constructor(buf: number[] | Uint8Array, width: number, height: number, opts?: GifWriterOptions);
    addFrame(
      x: number,
      y: number,
      w: number,
      h: number,
      indexedPixels: number[] | Uint8Array,
      opts?: GifFrameOptions,
    ): number;
    end(): number;
  }
}
