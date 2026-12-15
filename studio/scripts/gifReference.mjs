/**
 * Independent GIF89a reference compositor for the local owner-GIF verification
 * script (scripts/verify-owner-gif.mjs). Mirrors tests/helpers/gifReference.ts
 * but runs in plain Node without a bundler.
 *
 * Each frame is decoded alone onto a zeroed full-screen layer with omggif and
 * merged into a canvas using browser-verified rules: transparent initial
 * canvas (logical-screen background ignored), disposal 0/1 leave, disposal 2
 * clears the previous frame rect to transparent, disposal 3 restores the
 * pre-frame snapshot, transparent pixels retain what is underneath.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { GifReader } = require('omggif');

export function referenceDecodeGif(bytes) {
  const reader = new GifReader(bytes);
  const width = reader.width;
  const height = reader.height;
  const canvas = new Uint8ClampedArray(width * height * 4);
  let snapshot = null;
  let previousDisposal = 0;
  let previousRect = { x: 0, y: 0, width: 0, height: 0 };
  const frames = [];
  for (let i = 0; i < reader.numFrames(); i += 1) {
    const info = reader.frameInfo(i);
    if (i > 0) {
      if (previousDisposal === 2) {
        for (let row = 0; row < previousRect.height; row += 1) {
          const from = ((previousRect.y + row) * width + previousRect.x) * 4;
          canvas.fill(0, from, from + previousRect.width * 4);
        }
      } else if (previousDisposal === 3) {
        if (snapshot) canvas.set(snapshot);
        else canvas.fill(0);
      }
    }
    if ((info.disposal ?? 0) === 3) snapshot = canvas.slice();
    const layer = new Uint8ClampedArray(width * height * 4);
    reader.decodeAndBlitFrameRGBA(i, layer);
    for (let row = 0; row < info.height; row += 1) {
      const rowStart = ((info.y + row) * width + info.x) * 4;
      for (let col = 0; col < info.width; col += 1) {
        const offset = rowStart + col * 4;
        if (layer[offset + 3] === 255) {
          canvas[offset] = layer[offset];
          canvas[offset + 1] = layer[offset + 1];
          canvas[offset + 2] = layer[offset + 2];
          canvas[offset + 3] = 255;
        }
      }
    }
    frames.push({
      data: canvas.slice(),
      delayMs: info.delay <= 1 ? 100 : info.delay * 10,
      disposal: info.disposal ?? 0,
      x: info.x,
      y: info.y,
      width: info.width,
      height: info.height,
      transparentIndex: info.transparent_index,
      hasLocalPalette: info.has_local_palette,
    });
    previousDisposal = info.disposal ?? 0;
    previousRect = { x: info.x, y: info.y, width: info.width, height: info.height };
  }
  return {
    width,
    height,
    loopCount: reader.loopCount(),
    frames,
    durationMs: frames.reduce((sum, frame) => sum + frame.delayMs, 0),
  };
}

export function countTransparentPixels(data) {
  let count = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 128) count += 1;
  return count;
}

export function hashRgba(data) {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i += 1) {
    h ^= data[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function diffRgba(actual, expected) {
  let mismatches = 0;
  let totalAbs = 0;
  const pixels = expected.length / 4;
  for (let i = 0; i < expected.length; i += 4) {
    const d0 = Math.abs(actual[i] - expected[i]);
    const d1 = Math.abs(actual[i + 1] - expected[i + 1]);
    const d2 = Math.abs(actual[i + 2] - expected[i + 2]);
    const d3 = Math.abs(actual[i + 3] - expected[i + 3]);
    if (d0 || d1 || d2 || d3) {
      mismatches += 1;
      totalAbs += d0 + d1 + d2 + d3;
    }
  }
  return {
    mismatches,
    meanAbsDiff: totalAbs / expected.length,
    exactFraction: (pixels - mismatches) / pixels,
  };
}

export function compareOutputToSource(outputFrames, sourceFrames, width, height) {
  const results = [];
  const pixelCount = width * height;
  const stride = Math.max(1, Math.floor(pixelCount / 1500));
  for (let i = 0; i < outputFrames.length; i += 1) {
    const out = outputFrames[i].data;
    let bestIndex = 0;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let j = 0; j < sourceFrames.length; j += 1) {
      const src = sourceFrames[j].data;
      let score = 0;
      for (let p = 0; p < pixelCount; p += stride) {
        const o = p * 4;
        score +=
          Math.abs(out[o] - src[o]) +
          Math.abs(out[o + 1] - src[o + 1]) +
          Math.abs(out[o + 2] - src[o + 2]) +
          Math.abs(out[o + 3] - src[o + 3]);
        if (score >= bestScore) break;
      }
      if (score < bestScore) {
        bestScore = score;
        bestIndex = j;
      }
    }
    const diff = diffRgba(out, sourceFrames[bestIndex].data);
    results.push({
      frame: i,
      nearestSource: bestIndex,
      meanAbsDiff: Number(diff.meanAbsDiff.toFixed(3)),
      exactFraction: Number(diff.exactFraction.toFixed(4)),
    });
  }
  return results;
}
