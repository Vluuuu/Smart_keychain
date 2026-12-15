import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EDIT_TRANSFORM,
  clampEditTransform,
  computeCropGeometry,
  exportEditedBlob,
  isDefaultEditTransform,
  nudgeEditTransform,
  rotateEditTransform,
  type EditTransform,
} from '../../src/domain/imageOps';

function transform(patch: Partial<EditTransform> = {}): EditTransform {
  return { ...DEFAULT_EDIT_TRANSFORM, ...patch };
}

describe('computeCropGeometry', () => {
  it('fills the 240 square for a square image at defaults', () => {
    const geometry = computeCropGeometry(240, 240, transform());
    expect(geometry.scale).toBe(1);
    expect(geometry.scaledWidth).toBe(240);
    expect(geometry.scaledHeight).toBe(240);
    expect(geometry.maxOffsetX).toBe(0);
    expect(geometry.maxOffsetY).toBe(0);
  });

  it('covers a landscape image, allowing horizontal pan only', () => {
    const geometry = computeCropGeometry(480, 240, transform());
    expect(geometry.scale).toBe(1);
    expect(geometry.scaledWidth).toBe(480);
    expect(geometry.scaledHeight).toBe(240);
    expect(geometry.maxOffsetX).toBe(120);
    expect(geometry.maxOffsetY).toBe(0);
  });

  it('contains a landscape image with no pan possible', () => {
    const geometry = computeCropGeometry(480, 240, transform({ fit: 'contain' }));
    expect(geometry.scale).toBe(0.5);
    expect(geometry.scaledWidth).toBe(240);
    expect(geometry.scaledHeight).toBe(120);
    expect(geometry.maxOffsetX).toBe(0);
    expect(geometry.maxOffsetY).toBe(0);
  });

  it('swaps axes for quarter turns', () => {
    const geometry = computeCropGeometry(480, 240, transform({ rotation: 90 }));
    expect(geometry.scale).toBe(1);
    expect(geometry.scaledWidth).toBe(240);
    expect(geometry.scaledHeight).toBe(480);
    expect(geometry.maxOffsetX).toBe(0);
    expect(geometry.maxOffsetY).toBe(120);
  });

  it('scales by zoom and clamps zoom to the supported range', () => {
    const zoomed = computeCropGeometry(480, 240, transform({ zoom: 2 }));
    expect(zoomed.scale).toBe(2);
    expect(zoomed.scaledWidth).toBe(960);
    expect(zoomed.scaledHeight).toBe(480);
    expect(zoomed.maxOffsetX).toBe(360);
    expect(zoomed.maxOffsetY).toBe(120);

    const clampedHigh = computeCropGeometry(480, 240, transform({ zoom: 10 }));
    expect(clampedHigh.scale).toBe(3);

    const clampedLow = computeCropGeometry(480, 240, transform({ zoom: 0.2 }));
    expect(clampedLow.scale).toBe(1);
  });

  it('clamps offsets so no empty gap can appear', () => {
    const geometry = computeCropGeometry(480, 240, transform({ offsetX: 999, offsetY: -50 }));
    expect(geometry.offsetX).toBe(120);
    expect(geometry.offsetY).toBe(0);
  });

  it('keeps offsets at zero when the image is smaller than the output on an axis', () => {
    const geometry = computeCropGeometry(100, 50, transform({ fit: 'contain', offsetX: 30, offsetY: 30 }));
    expect(geometry.scale).toBeCloseTo(2.4);
    expect(geometry.offsetX).toBe(0);
    expect(geometry.offsetY).toBe(0);
  });

  it('supports a custom output size', () => {
    const geometry = computeCropGeometry(240, 240, transform(), 480);
    expect(geometry.scale).toBe(2);
    expect(geometry.scaledWidth).toBe(480);
  });

  it('rejects non-positive image dimensions', () => {
    expect(() => computeCropGeometry(0, 240, transform())).toThrow(/positive/);
    expect(() => computeCropGeometry(240, -1, transform())).toThrow(/positive/);
  });
});

describe('transform helpers', () => {
  it('rotates clockwise and counter-clockwise, resetting offsets', () => {
    const start = transform({ offsetX: 40, offsetY: 20 });
    const right = rotateEditTransform(start, 'right');
    expect(right.rotation).toBe(90);
    expect(right.offsetX).toBe(0);
    expect(right.offsetY).toBe(0);

    expect(rotateEditTransform(right, 'right').rotation).toBe(180);
    expect(rotateEditTransform(transform(), 'left').rotation).toBe(270);
    expect(rotateEditTransform(transform({ rotation: 270 }), 'right').rotation).toBe(0);
  });

  it('clamps nudges against the geometry', () => {
    const nudged = nudgeEditTransform(transform({ fit: 'cover' }), 480, 240, 500, 100);
    expect(nudged.offsetX).toBe(120);
    expect(nudged.offsetY).toBe(0);
  });

  it('clamps an edit transform', () => {
    const clamped = clampEditTransform(transform({ zoom: 99, offsetX: 1000 }), 480, 240);
    expect(clamped.zoom).toBe(3);
    // At 3× zoom the 480-wide image scales to 1440, so ±600 is the pan limit.
    expect(clamped.offsetX).toBe(600);
  });

  it('detects the default transform', () => {
    expect(isDefaultEditTransform(transform())).toBe(true);
    expect(isDefaultEditTransform(transform({ zoom: 1.5 }))).toBe(false);
    expect(isDefaultEditTransform(transform({ fit: 'contain' }))).toBe(false);
    expect(isDefaultEditTransform(transform({ rotation: 180 }))).toBe(false);
  });
});

describe('exportEditedBlob', () => {
  it('refuses to re-encode animated GIFs in M1', async () => {
    const image = {} as CanvasImageSource;
    await expect(exportEditedBlob(image, 240, 240, transform(), 'gif')).rejects.toThrow(
      /not available in M1/,
    );
  });
});
