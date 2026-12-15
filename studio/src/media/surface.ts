import { DISPLAY_SIZE } from '../domain/constants';
import { computeCropGeometry, type EditTransform } from '../domain/imageOps';
import type { ResampleMode } from './types';
import { MediaEngineError } from './types';

export type SurfaceContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type SurfaceCanvas = OffscreenCanvas | HTMLCanvasElement;

export interface Surface {
  canvas: SurfaceCanvas;
  ctx: SurfaceContext;
}

/**
 * Create a 2D drawing surface. OffscreenCanvas is preferred so the same code
 * runs inside Web Workers; a DOM canvas is used as a fallback on the main thread.
 */
export function createSurface(width: number, height: number): Surface {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new MediaEngineError('unsupported', 'Canvas 2D is not available for media processing.');
    }
    return { canvas, ctx };
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new MediaEngineError('unsupported', 'Canvas 2D is not available for media processing.');
    }
    return { canvas, ctx };
  }
  throw new MediaEngineError('unsupported', 'No canvas implementation is available in this environment.');
}

export function bytesToBlob(bytes: Uint8Array, type: string): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type });
}

export async function decodeImageBitmap(bytes: Uint8Array, mimeType: string): Promise<ImageBitmap> {
  if (typeof createImageBitmap !== 'function') {
    throw new MediaEngineError('unsupported', 'This browser cannot decode images for processing.');
  }
  try {
    return await createImageBitmap(bytesToBlob(bytes, mimeType));
  } catch {
    throw new MediaEngineError(
      'corrupt',
      'The image could not be decoded. The file may be corrupted or use an unsupported variant.',
    );
  }
}

/**
 * Draw `source` into a square raster (default 240 × 240) applying the shared
 * crop/rotate/zoom geometry. `resample: 'pixel'` disables image smoothing for
 * crisp nearest-neighbour pixel art; `'smooth'` uses high-quality filtering.
 * `background: null` leaves transparent pixels untouched.
 */
export function drawTransformed(
  ctx: SurfaceContext,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  transform: EditTransform,
  resample: ResampleMode,
  background: string | null,
  rasterSize: number = DISPLAY_SIZE,
): void {
  const geometry = computeCropGeometry(sourceWidth, sourceHeight, transform, DISPLAY_SIZE);
  const unit = rasterSize / DISPLAY_SIZE;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, rasterSize, rasterSize);
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, rasterSize, rasterSize);
  }
  ctx.setTransform(unit, 0, 0, unit, 0, 0);
  ctx.translate(DISPLAY_SIZE / 2 + geometry.offsetX, DISPLAY_SIZE / 2 + geometry.offsetY);
  ctx.rotate((transform.rotation * Math.PI) / 180);
  ctx.scale(geometry.scale, geometry.scale);
  ctx.imageSmoothingEnabled = resample === 'smooth';
  if (resample === 'smooth') {
    ctx.imageSmoothingQuality = 'high';
  }
  ctx.drawImage(source, -sourceWidth / 2, -sourceHeight / 2, sourceWidth, sourceHeight);
  ctx.restore();
}

export async function encodeSurface(
  surface: Surface,
  mimeType: string,
  quality?: number,
): Promise<Uint8Array> {
  const canvas = surface.canvas;
  let blob: Blob | null = null;
  if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas) {
    blob = await canvas.convertToBlob({ type: mimeType, quality });
  } else if (typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement) {
    blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, mimeType, quality);
    });
  }
  if (!blob) {
    throw new MediaEngineError('internal', 'The browser could not encode the processed image.');
  }
  return new Uint8Array(await blob.arrayBuffer());
}
