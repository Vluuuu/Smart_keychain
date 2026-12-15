#!/usr/bin/env node
/**
 * Local M2.1 acceptance check for the owner's Emerald-Doom.gif.
 *
 * The owner's media is copyrighted and is NOT part of this repository. Place
 * it at art/Emerald-Doom.gif (git-ignored) and run from studio/:
 *
 *   node scripts/verify-owner-gif.mjs
 *
 * The script runs the real studio engine in Chrome, decodes every output with
 * the independent reference compositor (scripts/gifReference.mjs), cross-checks
 * both source and outputs against Chrome's ImageDecoder, and verifies:
 *   - decoded frames match the reference pixel-for-pixel (no transparent holes)
 *   - Original / 5 / 10 / 12 / 15 / 20 FPS outputs keep duration, frames, pixels
 *   - global and per-frame palettes, and all three presets
 *   - opaque sources never gain transparent pixels
 *   - compliant unmodified media passes through byte-for-byte
 * Results are written to art/m21-owner-verification.json (git-ignored).
 */
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareOutputToSource,
  countTransparentPixels,
  hashRgba,
  referenceDecodeGif,
} from './gifReference.mjs';

const studioDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(studioDir, '..');
const ownerPath = join(repoRoot, 'art', 'Emerald-Doom.gif');
if (!existsSync(ownerPath)) {
  console.log('Skipped: art/Emerald-Doom.gif is not present locally (owner media is never committed).');
  process.exit(0);
}

const ownerBytes = new Uint8Array(readFileSync(ownerPath));
const sourceRef = referenceDecodeGif(ownerBytes);
const sourceTransparent = sourceRef.frames.reduce((sum, frame) => sum + countTransparentPixels(frame.data), 0);

const PORT = 5198;
const server = await createServer({
  root: studioDir,
  logLevel: 'error',
  server: { host: '127.0.0.1', port: PORT, strictPort: true },
});
await server.listen();

const browser = await chromium.launch({ channel: 'chrome', headless: true });
let payload;
try {
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  const base64 = Buffer.from(ownerBytes).toString('base64');
  payload = await page.evaluate(async (b64) => {
    const jobs = await import('/src/media/jobs.ts');
    const client = await import('/src/media/client.ts');
    const codec = await import('/src/media/gifCodec.ts');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const toB64 = (u8) => {
      let s = '';
      const chunk = 0x8000;
      for (let i = 0; i < u8.length; i += chunk) s += String.fromCharCode(...u8.subarray(i, i + chunk));
      return btoa(s);
    };
    async function chromeDecode(bytes) {
      if (typeof ImageDecoder === 'undefined') return null;
      const decoder = new ImageDecoder({ data: bytes.slice().buffer, type: 'image/gif' });
      await decoder.tracks.ready;
      await decoder.completed;
      const track = decoder.tracks.selectedTrack;
      const frames = [];
      for (let i = 0; i < track.frameCount; i += 1) {
        const { image } = await decoder.decode({ frameIndex: i });
        const canvas = new OffscreenCanvas(image.displayWidth, image.displayHeight);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let h = 0x811c9dc5;
        for (let k = 0; k < data.length; k += 1) {
          h ^= data[k];
          h = Math.imul(h, 0x01000193) >>> 0;
        }
        let transparent = 0;
        for (let k = 3; k < data.length; k += 4) if (data[k] < 128) transparent += 1;
        frames.push({ hash: h.toString(16).padStart(8, '0'), transparent, width: canvas.width, height: canvas.height });
        image.close();
      }
      return frames;
    }

    const transform = { rotation: 0, zoom: 1, fit: 'cover', offsetX: 0, offsetY: 0 };
    const structure = codec.readGifStructure(bytes);
    const source = {
      kind: 'gif',
      name: 'Emerald-Doom.gif',
      size: bytes.length,
      width: structure.width,
      height: structure.height,
      gif: { frameCount: structure.frameCount, durationMs: structure.durationMs, loopCount: structure.loopCount },
    };

    const out = {
      source: {
        size: bytes.length,
        width: structure.width,
        height: structure.height,
        frames: structure.frameCount,
        durationMs: structure.durationMs,
        loopCount: structure.loopCount,
        disposals: [...new Set(structure.frames.map((frame) => frame.disposal))],
        partialFrames: structure.frames.filter(
          (frame) => frame.x !== 0 || frame.y !== 0 || frame.width !== structure.width || frame.height !== structure.height,
        ).length,
        transparentFrames: structure.frames.filter((frame) => frame.transparentIndex !== null).length,
        localPaletteFrames: structure.frames.filter((frame) => frame.hasLocalPalette).length,
      },
      chromeSource: await chromeDecode(bytes),
      decode: null,
      cases: [],
    };

    // 1. Production decode path with default transform and transparency preserved.
    const clip = codec.decodeAndTransformGif({
      bytes,
      transform,
      resample: 'smooth',
      background: null,
      trimStartMs: 0,
      trimEndMs: null,
    });
    out.decode = {
      frames: clip.frames.length,
      durationMs: clip.durationMs,
      effectiveFps: clip.effectiveFps,
      hashes: clip.frames.map((frame) => {
        let h = 0x811c9dc5;
        for (let k = 0; k < frame.data.length; k += 1) {
          h ^= frame.data[k];
          h = Math.imul(h, 0x01000193) >>> 0;
        }
        let transparent = 0;
        for (let k = 3; k < frame.data.length; k += 4) if (frame.data[k] < 128) transparent += 1;
        return { hash: h.toString(16).padStart(8, '0'), transparent, delayMs: frame.delayMs };
      }),
    };

    const cases = [
      { id: 'reported-maxstorage-12fps-64-global-nodither', preset: 'max-storage', autoTune: false, preserveOriginal: true, settings: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 12, preserveTransparency: true } },
      { id: 'reported-maxstorage-autotune', preset: 'max-storage', autoTune: true, preserveOriginal: true },
      { id: 'fps-original-64-global-nodither', preset: 'high', autoTune: false, preserveOriginal: false, settings: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 0, preserveTransparency: true } },
      { id: 'fps-5-64-global-nodither', preset: 'high', autoTune: false, preserveOriginal: false, settings: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 5, preserveTransparency: true } },
      { id: 'fps-10-64-global-nodither', preset: 'high', autoTune: false, preserveOriginal: false, settings: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 10, preserveTransparency: true } },
      { id: 'fps-12-64-global-nodither', preset: 'high', autoTune: false, preserveOriginal: false, settings: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 12, preserveTransparency: true } },
      { id: 'fps-15-64-global-nodither', preset: 'high', autoTune: false, preserveOriginal: false, settings: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 15, preserveTransparency: true } },
      { id: 'fps-20-64-global-nodither', preset: 'high', autoTune: false, preserveOriginal: false, settings: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 20, preserveTransparency: true } },
      { id: 'fps-12-64-perframe-nodither', preset: 'high', autoTune: false, preserveOriginal: false, settings: { paletteSize: 64, paletteMode: 'per-frame', dither: false, targetFps: 12, preserveTransparency: true } },
      { id: 'fps-12-64-global-dither', preset: 'high', autoTune: false, preserveOriginal: false, settings: { paletteSize: 64, paletteMode: 'global', dither: true, targetFps: 12, preserveTransparency: true } },
      { id: 'preset-high-passthrough', preset: 'high', autoTune: true, preserveOriginal: true },
      { id: 'preset-balanced-passthrough', preset: 'balanced', autoTune: true, preserveOriginal: true },
      { id: 'preset-maxstorage-passthrough', preset: 'max-storage', autoTune: true, preserveOriginal: true },
      { id: 'preset-high-reencode', preset: 'high', autoTune: true, preserveOriginal: false },
      { id: 'preset-balanced-reencode', preset: 'balanced', autoTune: true, preserveOriginal: false },
      { id: 'preset-maxstorage-reencode', preset: 'max-storage', autoTune: true, preserveOriginal: false },
      { id: 'transparency-off-flatten', preset: 'max-storage', autoTune: false, preserveOriginal: true, settings: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 12, preserveTransparency: false, background: '#000000' } },
      { id: 'trim-1000-2000-64-global', preset: 'high', autoTune: false, preserveOriginal: false, settings: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 0, preserveTransparency: true, trimStartMs: 1000, trimEndMs: 2000 } },
    ];

    for (const c of cases) {
      const job = jobs.createGifJob({
        bytes,
        source,
        preset: c.preset,
        autoTune: c.autoTune,
        preserveOriginal: c.preserveOriginal,
        settings: { ...jobs.defaultGifSettings(c.preset), ...(c.settings ?? {}) },
      });
      try {
        const result = await client.runMediaJob(job);
        const entry = {
          id: c.id,
          preset: c.preset,
          autoTune: c.autoTune,
          preserveOriginal: c.preserveOriginal,
          size: result.size,
          passthrough: result.passthrough,
          frames: result.gif?.frameCount,
          durationMs: result.gif?.durationMs,
          effectiveFps: result.gif?.effectiveFps,
          loopCount: result.gif?.loopCount,
          trimmed: result.gif?.trimmed,
          targetBytes: result.targetBytes,
          targetMet: result.targetMet,
          tradeoffs: result.tradeoffs,
          message: result.message ?? null,
          effective: result.effective,
          attempts: result.attempts,
          elapsedMs: Math.round(result.elapsedMs),
          bytesB64: result.passthrough ? null : toB64(result.bytes),
          sameBytes: result.passthrough
            ? result.bytes.length === bytes.length && result.bytes.every((value, index) => value === bytes[index])
            : null,
          chromeFrames: result.passthrough ? null : await chromeDecode(result.bytes),
        };
        out.cases.push(entry);
      } catch (error) {
        out.cases.push({ id: c.id, error: { code: error?.code ?? 'internal', message: String(error?.message ?? error) } });
      }
    }
    return out;
  }, base64);
  if (pageErrors.length) console.error('Page errors:', pageErrors);
} finally {
  await browser.close();
  await server.close();
}

const sourceHashes = sourceRef.frames.map((frame) => hashRgba(frame.data));
const sourceTransparentCounts = sourceRef.frames.map((frame) => countTransparentPixels(frame.data));
const chromeSourceOk =
  payload.chromeSource !== null &&
  payload.chromeSource.length === sourceHashes.length &&
  payload.chromeSource.every(
    (frame, index) => frame.hash === sourceHashes[index] && frame.transparent === sourceTransparentCounts[index],
  );

const decodeMatches =
  payload.decode.hashes.length === sourceHashes.length &&
  payload.decode.hashes.every(
    (frame, index) =>
      frame.hash === sourceHashes[index] &&
      frame.transparent === sourceTransparentCounts[index] &&
      frame.delayMs === sourceRef.frames[index].delayMs,
  );
const decodeTransparentFrames = payload.decode.hashes.filter((frame) => frame.transparent > 0).length;

const report = {
  generatedAt: new Date().toISOString(),
  media: 'art/Emerald-Doom.gif (local owner media, not committed)',
  source: payload.source,
  sourceReference: {
    frames: sourceRef.frames.length,
    durationMs: sourceRef.durationMs,
    transparentPixelsTotal: sourceTransparent,
    chromeMatchesReference: chromeSourceOk,
  },
  productionDecode: {
    frames: payload.decode.frames,
    durationMs: payload.decode.durationMs,
    effectiveFps: payload.decode.effectiveFps,
    framesWithTransparentPixels: decodeTransparentFrames,
    matchesReferencePixelForPixel: decodeMatches,
  },
  cases: [],
};

let failures = 0;
const fail = (id, message) => {
  failures += 1;
  console.error(`FAIL ${id}: ${message}`);
};

for (const entry of payload.cases) {
  if (entry.error) {
    fail(entry.id, `engine error ${entry.error.code}: ${entry.error.message}`);
    report.cases.push({ id: entry.id, error: entry.error });
    continue;
  }
  const row = {
    id: entry.id,
    preset: entry.preset,
    autoTune: entry.autoTune,
    preserveOriginal: entry.preserveOriginal,
    passthrough: entry.passthrough,
    sameBytes: entry.sameBytes,
    size: entry.size,
    frames: entry.frames,
    durationMs: entry.durationMs,
    effectiveFps: Number(entry.effectiveFps.toFixed(2)),
    targetMet: entry.targetMet,
    tradeoffs: entry.tradeoffs,
    message: entry.message,
    attempts: entry.attempts,
    engineMs: entry.elapsedMs,
    effective: entry.effective,
  };

  if (entry.passthrough) {
    row.output = {
      frames: sourceRef.frames.length,
      durationMs: sourceRef.durationMs,
      transparentFrames: sourceTransparentCounts.filter((count) => count > 0).length,
      transparentMax: Math.max(...sourceTransparentCounts),
      chromeMatchesReference: chromeSourceOk,
    };
    if (entry.sameBytes !== true) fail(entry.id, 'passthrough bytes differ from the original file');
    if (sourceTransparent > 0) fail(entry.id, 'opaque source reported transparency');
  } else {
    const outBytes = new Uint8Array(Buffer.from(entry.bytesB64, 'base64'));
    const outRef = referenceDecodeGif(outBytes);
    const outHashes = outRef.frames.map((frame) => hashRgba(frame.data));
    const outTransparent = outRef.frames.map((frame) => countTransparentPixels(frame.data));
    const outDuration = outRef.frames.reduce((sum, frame) => sum + frame.delayMs, 0);
    const chromeOk =
      entry.chromeFrames !== null &&
      entry.chromeFrames.length === outHashes.length &&
      entry.chromeFrames.every(
        (frame, index) => frame.hash === outHashes[index] && frame.transparent === outTransparent[index],
      );
    const comparable =
      outRef.width === sourceRef.width && outRef.height === sourceRef.height;
    const comparisons = comparable
      ? compareOutputToSource(outRef.frames, sourceRef.frames, sourceRef.width, sourceRef.height)
      : [];
    const transparentFrames = outTransparent.filter((count) => count > 0).length;
    const expectedOpaque = sourceTransparent === 0 || entry.effective.preserveTransparency === false;
    row.output = {
      frames: outRef.frames.length,
      durationMs: outDuration,
      width: outRef.width,
      height: outRef.height,
      loopCount: outRef.loopCount,
      transparentFrames,
      transparentMax: Math.max(...outTransparent),
      disposals: [...new Set(outRef.frames.map((frame) => frame.disposal))],
      partialFrames: outRef.frames.filter(
        (frame) => frame.x !== 0 || frame.y !== 0 || frame.width !== outRef.width || frame.height !== outRef.height,
      ).length,
      chromeMatchesReference: chromeOk,
      noUnexpectedTransparency: expectedOpaque ? transparentFrames === 0 : null,
      transparentPreserved: expectedOpaque ? null : transparentFrames > 0,
      framesMatch: outRef.frames.length === entry.frames,
      durationMatch: outDuration === entry.durationMs,
      minExactPct: comparable ? Number((Math.min(...comparisons.map((c) => c.exactFraction)) * 100).toFixed(1)) : null,
      avgExactPct: comparable
        ? Number(((comparisons.reduce((sum, c) => sum + c.exactFraction, 0) / comparisons.length) * 100).toFixed(1))
        : null,
      worstMeanAbsDiff: comparable ? Number(Math.max(...comparisons.map((c) => c.meanAbsDiff)).toFixed(3)) : null,
      nearestSource: comparisons.slice(0, 8).map((c) => c.nearestSource),
    };
    if (!chromeOk) fail(entry.id, 'Chrome ImageDecoder output differs from the reference decoder');
    if (!row.output.framesMatch) fail(entry.id, `frame count ${outRef.frames.length} != reported ${entry.frames}`);
    if (!row.output.durationMatch) fail(entry.id, `duration ${outDuration} != reported ${entry.durationMs}`);
    if (row.output.noUnexpectedTransparency === false) {
      fail(entry.id, `opaque source produced ${transparentFrames} transparent frames (max ${row.output.transparentMax} px)`);
    }
    if (row.output.transparentPreserved === false) fail(entry.id, 'transparent source lost its transparency');
    if (comparable && row.output.minExactPct !== 100) {
      fail(entry.id, `pixel mismatch: minExactPct ${row.output.minExactPct}%, worst mean abs ${row.output.worstMeanAbsDiff}`);
    }
  }
  report.cases.push(row);
}

if (!chromeSourceOk) fail('source', 'Chrome ImageDecoder source differs from the reference decoder');
if (!decodeMatches) fail('decode', 'production decodeAndTransformGif differs from the reference decoder');
if (decodeTransparentFrames > 0) fail('decode', `${decodeTransparentFrames} decoded frames contain transparent pixels`);

const outPath = join(repoRoot, 'art', 'm21-owner-verification.json');
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`;
console.log(`Owner media: ${payload.source.width}×${payload.source.height}, ${payload.source.frames} frames, ${payload.source.durationMs} ms, ${kb(payload.source.size)}`);
console.log(`Source structure: disposals ${JSON.stringify(payload.source.disposals)}, partial frames ${payload.source.partialFrames}, transparent frames ${payload.source.transparentFrames}, local palettes ${payload.source.localPaletteFrames}`);
console.log(`Reference vs Chrome ImageDecoder (source): ${chromeSourceOk ? 'pixel-identical' : 'MISMATCH'} (${sourceRef.frames.length} frames)`);
console.log(`Production decode: ${payload.decode.frames} frames, ${payload.decode.durationMs} ms, ${payload.decode.effectiveFps.toFixed(1)} fps, transparent frames ${decodeTransparentFrames}, reference match ${decodeMatches ? 'pixel-identical' : 'MISMATCH'}`);
console.log('');
const header = ['Case', 'Output', 'Frames', 'Duration', 'FPS', 'Transparency', 'Pixels', 'Chrome', 'Tradeoffs'];
console.log(`| ${header.join(' | ')} |`);
console.log(`| ${header.map(() => '---').join(' | ')} |`);
for (const row of report.cases) {
  if (row.error) {
    console.log(`| ${row.id} | ERROR ${row.error.code} | — | — | — | — | — | — | ${row.error.message} |`);
    continue;
  }
  const o = row.output;
  const px = row.passthrough
    ? 'original bytes'
    : o.noUnexpectedTransparency === true
      ? `${o.minExactPct}% exact · Δ${o.worstMeanAbsDiff} · opaque`
      : `${o.minExactPct}% exact · Δ${o.worstMeanAbsDiff} · ${o.transparentFrames}/${o.frames} transparent frames`;
  console.log(
    `| ${row.id} | ${kb(row.size)}${row.passthrough ? ' (pass-through)' : ''} | ${o.frames} | ${o.durationMs} ms | ${row.effectiveFps.toFixed(1)} | ${row.passthrough ? 'original' : `${o.transparentFrames} frames / max ${o.transparentMax} px`} | ${px} | ${o.chromeMatchesReference ? 'ok' : 'MISMATCH'} | ${row.tradeoffs.join(' ').replace(/\|/g, '/') || '—'} |`,
  );
}
console.log(`\nWrote ${outPath}`);
if (failures > 0) {
  console.error(`\n${failures} verification failure(s).`);
  process.exit(1);
}
console.log('\nAll owner-GIF checks passed.');
