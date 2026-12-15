import { describe, expect, it } from 'vitest';
import { MAX_FILE_BYTES } from '../../src/domain/constants';
import {
  createGifJob,
  createPhotoJob,
  defaultGifSettings,
  defaultPhotoSettings,
  freshBytes,
  sanitizeGifSettings,
  sanitizePhotoSettings,
  withGifPreset,
  withPhotoPreset,
} from '../../src/media/jobs';
import type { MediaSourceInfo } from '../../src/media/types';
import { DEFAULT_EDIT_TRANSFORM } from '../../src/domain/imageOps';

const pngSource: MediaSourceInfo = {
  kind: 'png',
  name: 'Bloom',
  size: 1200,
  width: 320,
  height: 320,
};

const jpegSource: MediaSourceInfo = {
  kind: 'jpeg',
  name: 'Ridge',
  size: 2400,
  width: 640,
  height: 480,
};

describe('freshBytes', () => {
  it('returns an independent ArrayBuffer copy', () => {
    const input = new Uint8Array([1, 2, 3, 4]);
    const buffer = freshBytes(input);
    input[0] = 9;
    expect(new Uint8Array(buffer)).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(buffer.byteLength).toBe(4);
  });
});

describe('default settings', () => {
  it('maps presets to GIF parameters', () => {
    const high = defaultGifSettings('high');
    expect(high.paletteSize).toBe(256);
    expect(high.dither).toBe(true);
    expect(high.paletteMode).toBe('per-frame');
    expect(high.targetFps).toBe(0);
    expect(high.preserveTransparency).toBe(true);

    const max = defaultGifSettings('max-storage');
    expect(max.paletteSize).toBe(64);
    expect(max.dither).toBe(false);
    expect(max.paletteMode).toBe('global');
    expect(max.targetFps).toBe(12);
  });

  it('keeps the transform passed to default settings', () => {
    const transform = { ...DEFAULT_EDIT_TRANSFORM, zoom: 2, rotation: 90 as const };
    expect(defaultGifSettings('balanced', transform).transform).toEqual(transform);
    expect(defaultPhotoSettings(jpegSource, 'balanced', transform).transform).toEqual(transform);
  });

  it('derives photo format from the source kind', () => {
    const png = defaultPhotoSettings(pngSource, 'high');
    expect(png.format).toBe('png');
    expect(png.keepTransparency).toBe(true);
    expect(png.quality).toBe(0.92);

    const jpeg = defaultPhotoSettings(jpegSource, 'max-storage');
    expect(jpeg.format).toBe('jpeg');
    expect(jpeg.keepTransparency).toBe(false);
    expect(jpeg.quality).toBe(0.68);
  });

  it('applies presets without touching transform or trim', () => {
    const base = {
      ...defaultGifSettings('high'),
      trimStartMs: 200,
      trimEndMs: 1500,
      background: '#102030',
    };
    const next = withGifPreset(base, 'max-storage');
    expect(next.paletteSize).toBe(64);
    expect(next.paletteMode).toBe('global');
    expect(next.targetFps).toBe(12);
    expect(next.trimStartMs).toBe(200);
    expect(next.trimEndMs).toBe(1500);
    expect(next.background).toBe('#102030');

    const photo = withPhotoPreset(defaultPhotoSettings(jpegSource, 'high'), 'balanced');
    expect(photo.quality).toBe(0.84);
  });
});

describe('sanitizePhotoSettings', () => {
  it('clamps quality and validates background, format and resample', () => {
    const low = sanitizePhotoSettings({
      ...defaultPhotoSettings(jpegSource, 'high'),
      quality: 0.1,
      background: 'red',
      resample: 'pixel',
    });
    expect(low.quality).toBe(0.4);
    expect(low.background).toBe('#000000');
    expect(low.resample).toBe('pixel');

    const high = sanitizePhotoSettings({
      ...defaultPhotoSettings(jpegSource, 'high'),
      quality: 5,
      format: 'gif' as never,
      background: '#AABBCC',
    });
    expect(high.quality).toBe(1);
    expect(high.format).toBe('jpeg');
    expect(high.background).toBe('#AABBCC');
  });
});

describe('sanitizeGifSettings', () => {
  it('clamps trim values into the clip duration', () => {
    const base = defaultGifSettings('balanced');
    const negative = sanitizeGifSettings({ ...base, trimStartMs: -500, trimEndMs: 99999 }, 3000);
    expect(negative.trimStartMs).toBe(0);
    expect(negative.trimEndMs).toBe(3000);

    const nearEnd = sanitizeGifSettings({ ...base, trimStartMs: 2995, trimEndMs: null }, 3000);
    expect(nearEnd.trimStartMs).toBe(2990);
    expect(nearEnd.trimEndMs).toBeNull();

    const inverted = sanitizeGifSettings({ ...base, trimStartMs: 1000, trimEndMs: 10 }, 3000);
    expect(inverted.trimEndMs).toBe(1010);
  });

  it('drops invalid FPS and palette values to safe defaults', () => {
    const result = sanitizeGifSettings(
      {
        ...defaultGifSettings('balanced'),
        targetFps: 7 as never,
        paletteSize: 100 as never,
        background: 'oops',
      },
      1000,
    );
    expect(result.targetFps).toBe(0);
    expect(result.paletteSize).toBe(128);
    expect(result.background).toBe('#000000');
  });

  it('normalises trimEnd to null when the source duration is unknown', () => {
    const result = sanitizeGifSettings(
      { ...defaultGifSettings('balanced'), trimStartMs: 400, trimEndMs: 800 },
      0,
    );
    expect(result.trimStartMs).toBe(0);
    expect(result.trimEndMs).toBeNull();
  });
});

describe('job factories', () => {
  it('creates a photo job with a detached copy of the bytes', () => {
    const bytes = new Uint8Array([9, 8, 7]);
    const job = createPhotoJob({
      bytes,
      source: jpegSource,
      preset: 'balanced',
      autoTune: true,
      preserveOriginal: true,
      settings: defaultPhotoSettings(jpegSource, 'balanced'),
    });
    bytes[0] = 0;
    expect(new Uint8Array(job.bytes)).toEqual(new Uint8Array([9, 8, 7]));
    expect(job.kind).toBe('photo');
    expect(job.sourceMime).toBe('image/jpeg');
    expect(job.targetBytes).toBe(MAX_FILE_BYTES);
    expect(job.autoTune).toBe(true);
    expect(job.preserveOriginal).toBe(true);
  });

  it('creates a GIF job sanitised against the source duration', () => {
    const gifSource: MediaSourceInfo = {
      kind: 'gif',
      name: 'Loop',
      size: 9000,
      width: 240,
      height: 240,
      gif: { frameCount: 24, durationMs: 2000, loopCount: 0 },
    };
    const job = createGifJob({
      bytes: new Uint8Array([1, 2, 3]),
      source: gifSource,
      preset: 'max-storage',
      autoTune: true,
      preserveOriginal: true,
      settings: { ...defaultGifSettings('max-storage'), trimEndMs: 9999 },
      targetBytes: 1000,
    });
    expect(job.kind).toBe('gif');
    expect(job.settings.trimEndMs).toBe(2000);
    expect(job.settings.targetFps).toBe(12);
    expect(job.targetBytes).toBe(1000);
  });
});
