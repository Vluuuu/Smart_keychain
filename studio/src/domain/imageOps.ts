import { DISPLAY_SIZE, MIME_BY_KIND } from './constants';
import { clamp } from './format';
import type { MediaKind } from './types';

export type Rotation = 0 | 90 | 180 | 270;
export type FitMode = 'cover' | 'contain';

export interface EditTransform {
  rotation: Rotation;
  zoom: number;
  fit: FitMode;
  /** Offset in 240 × 240 output pixels, applied after rotation and scaling. */
  offsetX: number;
  offsetY: number;
}

export interface CropGeometry {
  scale: number;
  scaledWidth: number;
  scaledHeight: number;
  maxOffsetX: number;
  maxOffsetY: number;
  offsetX: number;
  offsetY: number;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 3;
export const DEFAULT_EDIT_TRANSFORM: EditTransform = {
  rotation: 0,
  zoom: 1,
  fit: 'cover',
  offsetX: 0,
  offsetY: 0,
};

/**
 * Pure geometry shared by the preview canvas and the 240 × 240 export.
 * Offsets are expressed in output pixels and clamped so no empty gap appears
 * along an axis where the transformed image is larger than the output.
 */
export function computeCropGeometry(
  imageWidth: number,
  imageHeight: number,
  transform: EditTransform,
  outputSize: number = DISPLAY_SIZE,
): CropGeometry {
  if (imageWidth <= 0 || imageHeight <= 0) {
    throw new Error('Image dimensions must be positive.');
  }

  const quarterTurn = transform.rotation === 90 || transform.rotation === 270;
  const rotatedWidth = quarterTurn ? imageHeight : imageWidth;
  const rotatedHeight = quarterTurn ? imageWidth : imageHeight;

  const baseScale =
    transform.fit === 'cover'
      ? Math.max(outputSize / rotatedWidth, outputSize / rotatedHeight)
      : Math.min(outputSize / rotatedWidth, outputSize / rotatedHeight);

  const zoom = clamp(transform.zoom, MIN_ZOOM, MAX_ZOOM);
  const scale = baseScale * zoom;
  const scaledWidth = rotatedWidth * scale;
  const scaledHeight = rotatedHeight * scale;
  const maxOffsetX = Math.max(0, (scaledWidth - outputSize) / 2);
  const maxOffsetY = Math.max(0, (scaledHeight - outputSize) / 2);

  return {
    scale,
    scaledWidth,
    scaledHeight,
    maxOffsetX,
    maxOffsetY,
    offsetX: clamp(transform.offsetX, -maxOffsetX, maxOffsetX),
    offsetY: clamp(transform.offsetY, -maxOffsetY, maxOffsetY),
  };
}

export function clampEditTransform(
  transform: EditTransform,
  imageWidth: number,
  imageHeight: number,
): EditTransform {
  const geometry = computeCropGeometry(imageWidth, imageHeight, transform);
  return {
    ...transform,
    zoom: clamp(transform.zoom, MIN_ZOOM, MAX_ZOOM),
    offsetX: geometry.offsetX,
    offsetY: geometry.offsetY,
  };
}

export function rotateEditTransform(transform: EditTransform, direction: 'left' | 'right'): EditTransform {
  const delta = direction === 'right' ? 90 : 270;
  const rotation = (((transform.rotation + delta) % 360) + 360) % 360;
  return {
    ...transform,
    rotation: rotation as Rotation,
    offsetX: 0,
    offsetY: 0,
  };
}

export function nudgeEditTransform(
  transform: EditTransform,
  imageWidth: number,
  imageHeight: number,
  deltaX: number,
  deltaY: number,
): EditTransform {
  return clampEditTransform(
    { ...transform, offsetX: transform.offsetX + deltaX, offsetY: transform.offsetY + deltaY },
    imageWidth,
    imageHeight,
  );
}

export function isDefaultEditTransform(transform: EditTransform): boolean {
  return (
    transform.rotation === 0 &&
    transform.fit === 'cover' &&
    transform.zoom === 1 &&
    transform.offsetX === 0 &&
    transform.offsetY === 0
  );
}

/**
 * Draw the edited image into a square canvas context.
 * Geometry is always computed in 240-unit space, then scaled to `rasterSize`.
 */
export function drawEditedImage(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  imageWidth: number,
  imageHeight: number,
  transform: EditTransform,
  rasterSize: number,
  background: string | null,
): void {
  const geometry = computeCropGeometry(imageWidth, imageHeight, transform, DISPLAY_SIZE);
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
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, -imageWidth / 2, -imageHeight / 2, imageWidth, imageHeight);
  ctx.restore();
}

/** Render a crisp square preview (default 720 px) with identical framing to the export. */
export function renderEditorPreview(
  canvas: HTMLCanvasElement,
  image: CanvasImageSource,
  imageWidth: number,
  imageHeight: number,
  transform: EditTransform,
  rasterSize = 720,
  background: string | null = null,
): void {
  if (canvas.width !== rasterSize) canvas.width = rasterSize;
  if (canvas.height !== rasterSize) canvas.height = rasterSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  // PNG letterboxing stays transparent (CSS checkerboard); JPEG uses black so
  // the preview matches the exported file.
  drawEditedImage(ctx, image, imageWidth, imageHeight, transform, rasterSize, background);
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('The browser could not encode the edited image.'));
      },
      mimeType,
      quality,
    );
  });
}

/** Export the edited raster as a 240 × 240 JPG or PNG blob. GIFs are not editable in M1. */
export async function exportEditedBlob(
  image: CanvasImageSource,
  imageWidth: number,
  imageHeight: number,
  transform: EditTransform,
  kind: MediaKind,
): Promise<Blob> {
  if (kind === 'gif') {
    throw new Error('Animated GIF editing is not available in M1.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = DISPLAY_SIZE;
  canvas.height = DISPLAY_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not available in this browser.');

  const isJpeg = kind === 'jpeg';
  drawEditedImage(ctx, image, imageWidth, imageHeight, transform, DISPLAY_SIZE, isJpeg ? '#000000' : null);
  return canvasToBlob(canvas, MIME_BY_KIND[kind], isJpeg ? 0.88 : undefined);
}

export function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('The image could not be loaded for editing.'));
    };
    image.src = url;
  });
}
