#!/usr/bin/env node
/**
 * Runs the real M2 media engine (inside the media Web Worker, in Chrome)
 * against every fixture and writes docs/m2-benchmarks.json plus a markdown
 * table on stdout.
 *
 * Since M2.1 every GIF row also verifies rendered pixel content:
 *  - the source and output GIFs are decoded with an independent reference
 *    compositor (tests/helpers/gifReference.ts);
 *  - small fixtures are additionally cross-checked against Chrome's own
 *    ImageDecoder, pixel hash by pixel hash;
 *  - opaque sources must produce output frames with zero transparent pixels,
 *    preserved-transparency sources must keep their transparency;
 *  - output frames are compared against the closest source frame (exact pixel
 *    percentage and mean absolute difference), and frame count / duration must
 *    match the engine's reported metadata.
 *
 * Usage (from studio/): npm run benchmark
 */
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const studioDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(studioDir, '..');
const docsDir = join(repoRoot, 'docs');
mkdirSync(docsDir, { recursive: true });

const PORT = 5199;
const server = await createServer({
  root: studioDir,
  logLevel: 'error',
  server: { host: '127.0.0.1', port: PORT, strictPort: true },
});
await server.listen();

const browser = await chromium.launch({ channel: 'chrome', headless: true });
let rows;
try {
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });

  rows = await page.evaluate(async () => {
    const jobs = await import('/src/media/jobs.ts');
    const client = await import('/src/media/client.ts');
    const codec = await import('/src/media/gifCodec.ts');
    const reference = await import('/tests/helpers/gifReference.ts');

    const transform = (patch = {}) => ({
      rotation: 0,
      zoom: 1,
      fit: 'cover',
      offsetX: 0,
      offsetY: 0,
      ...patch,
    });

    // Each case runs with fresh job bytes; source metadata is derived from the
    // fixture itself so the engine sees the same inputs as the UI.
    const cases = [
      { id: 'emerald-synthetic-passthrough', file: 'emerald-doom-synthetic.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true },
      { id: 'emerald-synthetic-reencode', file: 'emerald-doom-synthetic.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: false },
      { id: 'emerald-synthetic-high-reencode', file: 'emerald-doom-synthetic.gif', kind: 'gif', preset: 'high', autoTune: true, preserveOriginal: false },
      { id: 'emerald-synthetic-maxstorage', file: 'emerald-doom-synthetic.gif', kind: 'gif', preset: 'max-storage', autoTune: true, preserveOriginal: true },
      { id: 'large-1080-gif-balanced', file: 'large-1080.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true },
      { id: 'large-1080-gif-high', file: 'large-1080.gif', kind: 'gif', preset: 'high', autoTune: true, preserveOriginal: true },
      { id: 'noisy-240-over512-balanced', file: 'noisy-240-over512.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true },
      { id: 'noisy-240-over512-high', file: 'noisy-240-over512.gif', kind: 'gif', preset: 'high', autoTune: true, preserveOriginal: true },
      { id: 'noisy-manual-unreachable', file: 'noisy-240-over512.gif', kind: 'gif', preset: 'high', autoTune: false, preserveOriginal: true, gif: { paletteSize: 256, paletteMode: 'per-frame', dither: false } },
      { id: 'variable-delays-balanced', file: 'variable-delays.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true },
      { id: 'variable-delays-trim-200-600', file: 'variable-delays.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true, gif: { trimStartMs: 200, trimEndMs: 600 } },
      { id: 'variable-delays-fps-10', file: 'variable-delays.gif', kind: 'gif', preset: 'balanced', autoTune: false, preserveOriginal: true, gif: { targetFps: 10 } },
      { id: 'variable-delays-fps-5', file: 'variable-delays.gif', kind: 'gif', preset: 'balanced', autoTune: false, preserveOriginal: true, gif: { targetFps: 5 } },
      { id: 'transparent-keep', file: 'transparent-240.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true },
      { id: 'transparent-flatten', file: 'transparent-240.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true, gif: { preserveTransparency: false, background: '#102030' } },
      { id: 'partial-disposal-finite', file: 'partial-disposal-finite.gif', kind: 'gif', preset: 'high', autoTune: true, preserveOriginal: true },
      { id: 'partial-disposal-finite-reencode', file: 'partial-disposal-finite.gif', kind: 'gif', preset: 'high', autoTune: true, preserveOriginal: false },
      // M2.1 delta-transparency regression fixtures
      { id: 'delta-transparency-reencode-12fps-64-global', file: 'delta-transparency-240.gif', kind: 'gif', preset: 'max-storage', autoTune: false, preserveOriginal: true },
      { id: 'delta-transparency-fps-5-64-global', file: 'delta-transparency-240.gif', kind: 'gif', preset: 'high', autoTune: false, preserveOriginal: false, gif: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 5 } },
      { id: 'delta-transparency-fps-10-64-global', file: 'delta-transparency-240.gif', kind: 'gif', preset: 'high', autoTune: false, preserveOriginal: false, gif: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 10 } },
      { id: 'delta-transparency-fps-15-64-global', file: 'delta-transparency-240.gif', kind: 'gif', preset: 'high', autoTune: false, preserveOriginal: false, gif: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 15 } },
      { id: 'delta-transparency-fps-20-64-global', file: 'delta-transparency-240.gif', kind: 'gif', preset: 'high', autoTune: false, preserveOriginal: false, gif: { paletteSize: 64, paletteMode: 'global', dither: false, targetFps: 20 } },
      { id: 'delta-transparency-12fps-64-perframe', file: 'delta-transparency-240.gif', kind: 'gif', preset: 'max-storage', autoTune: false, preserveOriginal: true, gif: { paletteSize: 64, paletteMode: 'per-frame', dither: false, targetFps: 12 } },
      { id: 'delta-transparency-preset-high', file: 'delta-transparency-240.gif', kind: 'gif', preset: 'high', autoTune: true, preserveOriginal: false },
      { id: 'delta-transparency-preset-balanced', file: 'delta-transparency-240.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: false },
      { id: 'delta-transparency-preset-maxstorage', file: 'delta-transparency-240.gif', kind: 'gif', preset: 'max-storage', autoTune: true, preserveOriginal: false },
      { id: 'delta-disposal-mixed-reencode', file: 'delta-disposal-mixed.gif', kind: 'gif', preset: 'high', autoTune: true, preserveOriginal: false },
      { id: 'delta-local-palettes-reencode', file: 'delta-local-palettes.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: false },
      { id: 'delta-transparent-base-keep', file: 'delta-transparent-base.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true },
      { id: 'delta-transparent-base-reencode', file: 'delta-transparent-base.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: false },
      { id: 'delta-transparent-base-flatten', file: 'delta-transparent-base.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true, gif: { preserveTransparency: false, background: '#102030' } },
      { id: 'high-frame-count-reencode', file: 'high-frame-count.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: false },
      { id: 'high-frame-count-fps-10', file: 'high-frame-count.gif', kind: 'gif', preset: 'balanced', autoTune: false, preserveOriginal: false, gif: { targetFps: 10 } },
      { id: 'high-frame-count-maxstorage', file: 'high-frame-count.gif', kind: 'gif', preset: 'max-storage', autoTune: true, preserveOriginal: false },
      { id: 'pixel-art-gif-nearest', file: 'pixel-art-96.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true, gif: { resample: 'pixel', paletteSize: 16, dither: false } },
      { id: 'pixel-art-gif-smooth', file: 'pixel-art-96.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true, gif: { resample: 'smooth', paletteSize: 16, dither: false } },
      { id: 'zero-delay-normalized', file: 'zero-delay.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true },
      { id: 'corrupt-gif', file: 'corrupt.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true, expectError: true },
      { id: 'truncated-gif', file: 'truncated.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true, expectError: true },
      { id: 'oversized-memory-gif', file: 'oversized-memory.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true, expectError: true },
      { id: 'too-many-frames-gif', file: 'too-many-frames.gif', kind: 'gif', preset: 'balanced', autoTune: true, preserveOriginal: true, expectError: true },
      { id: 'photo-large-jpg-balanced', file: 'photo-large.jpg', kind: 'jpeg', preset: 'balanced', autoTune: true, preserveOriginal: true },
      { id: 'photo-large-jpg-high', file: 'photo-large.jpg', kind: 'jpeg', preset: 'high', autoTune: true, preserveOriginal: true },
      { id: 'photo-large-jpg-maxstorage', file: 'photo-large.jpg', kind: 'jpeg', preset: 'max-storage', autoTune: true, preserveOriginal: true },
      { id: 'photo-large-jpg-manual-q95', file: 'photo-large.jpg', kind: 'jpeg', preset: 'high', autoTune: false, preserveOriginal: true, photo: { quality: 0.95 } },
      { id: 'photo-large-png-balanced', file: 'photo-large.png', kind: 'png', preset: 'balanced', autoTune: true, preserveOriginal: true },
      { id: 'photo-large-png-to-jpeg', file: 'photo-large.png', kind: 'png', preset: 'balanced', autoTune: true, preserveOriginal: true, photo: { format: 'jpeg', quality: 0.84 } },
      { id: 'photo-alpha-png-keep', file: 'photo-alpha.png', kind: 'png', preset: 'balanced', autoTune: true, preserveOriginal: true },
      { id: 'photo-alpha-png-flatten', file: 'photo-alpha.png', kind: 'png', preset: 'balanced', autoTune: true, preserveOriginal: true, photo: { keepTransparency: false, background: '#102030' } },
      { id: 'photo-alpha-to-jpeg', file: 'photo-alpha.png', kind: 'png', preset: 'balanced', autoTune: true, preserveOriginal: true, photo: { format: 'jpeg', background: '#ffffff' } },
      { id: 'photo-portrait-fit-rotate', file: 'photo-portrait.jpg', kind: 'jpeg', preset: 'balanced', autoTune: true, preserveOriginal: true, photo: { transform: transform({ fit: 'contain', rotation: 90, background: '#1a2b3c' }) } },
      { id: 'photo-portrait-zoom-crop', file: 'photo-portrait.jpg', kind: 'jpeg', preset: 'balanced', autoTune: true, preserveOriginal: true, photo: { transform: transform({ zoom: 1.8, offsetX: 24, offsetY: -16 }) } },
      { id: 'photo-pixel-png-nearest', file: 'photo-pixel-96.png', kind: 'png', preset: 'high', autoTune: true, preserveOriginal: true, photo: { format: 'png', resample: 'pixel' } },
      { id: 'photo-pixel-png-smooth', file: 'photo-pixel-96.png', kind: 'png', preset: 'high', autoTune: true, preserveOriginal: true, photo: { format: 'png', resample: 'smooth' } },
      { id: 'photo-small-240-passthrough', file: 'photo-small-240.jpg', kind: 'jpeg', preset: 'balanced', autoTune: true, preserveOriginal: true },
      { id: 'photo-too-wide', file: 'photo-too-wide.png', kind: 'png', preset: 'balanced', autoTune: true, preserveOriginal: true, expectError: true },
      { id: 'photo-corrupt', file: 'photo-corrupt.jpg', kind: 'jpeg', preset: 'balanced', autoTune: true, preserveOriginal: true, expectError: true },
    ];

    const sourceRefCache = new Map();
    const chromeCheckCache = new Map();

    async function chromeDecodeCheck(bytes) {
      if (typeof ImageDecoder === 'undefined') return { available: false };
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
      return { available: true, frames };
    }

    function sameBytes(a, b) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
      return true;
    }

    const results = [];
    for (const testCase of cases) {
      const started = performance.now();
      const response = await fetch(`/tests/fixtures/${testCase.file}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      let source;
      try {
        if (testCase.kind === 'gif') {
          const structure = codec.readGifStructure(bytes);
          source = {
            kind: 'gif',
            name: testCase.id,
            size: bytes.length,
            width: structure.width,
            height: structure.height,
            gif: {
              frameCount: structure.frameCount,
              durationMs: structure.durationMs,
              loopCount: structure.loopCount,
            },
          };
        } else {
          const bitmap = await createImageBitmap(new Blob([bytes]));
          source = {
            kind: testCase.kind,
            name: testCase.id,
            size: bytes.length,
            width: bitmap.width,
            height: bitmap.height,
          };
          bitmap.close();
        }
      } catch (error) {
        // Probing failed (e.g. corrupt or over-limit fixture). Continue into the
        // engine with placeholder metadata so the engine's own error mapping is
        // exercised as well, and record that the probe rejected it.
        results.push({
          id: `${testCase.id}:probe`,
          file: testCase.file,
          preset: testCase.preset,
          autoTune: testCase.autoTune,
          preserveOriginal: testCase.preserveOriginal,
          probeRejected: true,
          error: {
            stage: 'probe',
            code: typeof error?.code === 'string' ? error.code : 'corrupt',
            message: String(error?.message ?? error),
          },
          wallMs: Math.round(performance.now() - started),
        });
        // Deliberately non-compliant placeholder metadata (over the 512 KiB
        // device limit) so the engine cannot pass the bytes through and must
        // actually decode the corrupt/over-limit fixture itself.
        source = {
          kind: testCase.kind,
          name: testCase.id,
          size: 512 * 1024 + 1,
          width: 240,
          height: 240,
          ...(testCase.kind === 'gif'
            ? { gif: { frameCount: 1, durationMs: 100, loopCount: 0 } }
            : {}),
        };
      }

      let job;
      try {
        if (testCase.kind === 'gif') {
          job = jobs.createGifJob({
            bytes,
            source,
            preset: testCase.preset,
            autoTune: testCase.autoTune,
            preserveOriginal: testCase.preserveOriginal,
            settings: { ...jobs.defaultGifSettings(testCase.preset), ...(testCase.gif ?? {}) },
          });
        } else {
          job = jobs.createPhotoJob({
            bytes,
            source,
            preset: testCase.preset,
            autoTune: testCase.autoTune,
            preserveOriginal: testCase.preserveOriginal,
            settings: { ...jobs.defaultPhotoSettings(source, testCase.preset), ...(testCase.photo ?? {}) },
          });
        }
      } catch (error) {
        results.push({
          id: testCase.id,
          file: testCase.file,
          preset: testCase.preset,
          autoTune: testCase.autoTune,
          preserveOriginal: testCase.preserveOriginal,
          error: { stage: 'job', code: 'invalid', message: String(error?.message ?? error) },
          wallMs: Math.round(performance.now() - started),
        });
        continue;
      }

      try {
        const result = await client.runMediaJob(job);
        const wallMs = Math.round(performance.now() - started);
        const row = {
          id: testCase.id,
          file: testCase.file,
          kind: result.kind,
          preset: testCase.preset,
          autoTune: testCase.autoTune,
          preserveOriginal: testCase.preserveOriginal,
          source: {
            width: source.width,
            height: source.height,
            size: bytes.length,
            frames: source.gif?.frameCount,
            durationMs: source.gif?.durationMs,
            loopCount: source.gif?.loopCount,
          },
          output: {
            width: result.width,
            height: result.height,
            size: result.size,
            mimeType: result.mimeType,
            frames: result.gif?.frameCount,
            durationMs: result.gif?.durationMs,
            loopCount: result.gif?.loopCount,
            effectiveFps: result.gif?.effectiveFps,
            trimmed: result.gif?.trimmed,
          },
          passthrough: result.passthrough,
          compressionRatio: Number(result.compressionRatio.toFixed(4)),
          targetBytes: result.targetBytes,
          targetMet: result.targetMet,
          tradeoffs: result.tradeoffs,
          message: result.message ?? null,
          effective: result.effective,
          attempts: result.attempts,
          engineMs: Math.round(result.elapsedMs),
          wallMs,
        };
        // Verify encoded output is structurally valid and matches the report.
        if (result.kind === 'gif') {
          const check = codec.readGifStructure(result.bytes);
          row.verify = {
            valid: true,
            frames: check.frameCount,
            durationMs: check.durationMs,
            loopCount: check.loopCount,
            disposalModes: [...new Set(check.frames.map((frame) => frame.disposal))],
            framesMatch: check.frameCount === result.gif.frameCount,
            durationMatch: check.durationMs === result.gif.durationMs,
            loopMatch: check.loopCount === result.gif.loopCount,
          };

          // Pixel verification with the independent reference compositor.
          const srcRef = reference.referenceComposite(bytes);
          const outRef = reference.referenceComposite(result.bytes);
          const srcTransparent = reference.totalTransparentPixels(srcRef.frames);
          const outTransparentPerFrame = outRef.frames.map((frame) => reference.countTransparentPixels(frame.data));
          const outTransparentFrames = outTransparentPerFrame.filter((count) => count > 0).length;
          const outDurationMs = outRef.frames.reduce((sum, frame) => sum + frame.delayMs, 0);
          // Direct frame comparison only makes sense when the output keeps the
          // source resolution; resized outputs are validated for metadata and
          // transparency, not by diffing different rasters.
          const comparable =
            result.width === srcRef.width &&
            result.height === srcRef.height &&
            outRef.frames.every((frame) => frame.data.length === srcRef.width * srcRef.height * 4);
          const comparisons = comparable
            ? reference.compareOutputToSource(outRef.frames, srcRef.frames, srcRef.width, srcRef.height)
            : [];
          const minExact = comparable ? Math.min(...comparisons.map((entry) => entry.exactFraction)) : null;
          const avgExact = comparable
            ? comparisons.reduce((sum, entry) => sum + entry.exactFraction, 0) / comparisons.length
            : null;
          const worstMeanAbs = comparable ? Math.max(...comparisons.map((entry) => entry.meanAbsDiff)) : null;
          const expectedOpaque = srcTransparent === 0 || result.effective.preserveTransparency === false;
          const noUnexpectedTransparency = expectedOpaque ? outTransparentFrames === 0 : null;
          const transparentPreserved = expectedOpaque ? null : outTransparentFrames > 0;
          row.verify.pixels = {
            referenceFrames: srcRef.frames.length,
            outputFrames: outRef.frames.length,
            framesMatch: outRef.frames.length === result.gif.frameCount,
            durationMs: outDurationMs,
            durationMatch: outDurationMs === result.gif.durationMs,
            sourceTransparentPixels: srcTransparent,
            outputTransparentFrames: outTransparentFrames,
            outputTransparentMaxPixels: Math.max(...outTransparentPerFrame),
            noUnexpectedTransparency,
            transparentPreserved,
            comparable,
            minExactPct: minExact === null ? null : Number((minExact * 100).toFixed(1)),
            avgExactPct: avgExact === null ? null : Number((avgExact * 100).toFixed(1)),
            worstMeanAbsDiff: worstMeanAbs === null ? null : Number(worstMeanAbs.toFixed(3)),
            nearestSource: comparisons.slice(0, 8).map((entry) => entry.nearestSource),
          };
          if (result.passthrough) {
            row.verify.pixels.sameBytes = sameBytes(result.bytes, bytes);
          }

          // Cross-check the reference compositor against Chrome's ImageDecoder
          // for small fixtures (bounded so the benchmark stays fast).
          if (srcRef.frames.length <= 60 && srcRef.width * srcRef.height <= 240 * 240) {
            let chromeCheck = chromeCheckCache.get(testCase.file);
            if (!chromeCheck) {
              const chromeFrames = await chromeDecodeCheck(bytes);
              if (!chromeFrames.available) {
                chromeCheck = { available: false };
              } else {
                const refHashes = srcRef.frames.map((frame) => reference.hashRgba(frame.data));
                const refTransparent = srcRef.frames.map((frame) => reference.countTransparentPixels(frame.data));
                const match =
                  chromeFrames.frames.length === refHashes.length &&
                  chromeFrames.frames.every(
                    (frame, index) => frame.hash === refHashes[index] && frame.transparent === refTransparent[index],
                  );
                chromeCheck = { available: true, match, chromeFrames: chromeFrames.frames.length };
              }
              chromeCheckCache.set(testCase.file, chromeCheck);
            }
            row.verify.referenceMatchesChrome = chromeCheck.available ? chromeCheck.match : null;
          }
        } else {
          const magic = Array.from(result.bytes.slice(0, 4));
          row.verify = {
            valid:
              result.mimeType === 'image/png'
                ? magic[0] === 0x89 && magic[1] === 0x50
                : magic[0] === 0xff && magic[1] === 0xd8,
          };
        }
        results.push(row);
      } catch (error) {
        results.push({
          id: testCase.id,
          file: testCase.file,
          kind: testCase.kind,
          preset: testCase.preset,
          autoTune: testCase.autoTune,
          preserveOriginal: testCase.preserveOriginal,
          source: {
            width: source.width,
            height: source.height,
            size: bytes.length,
            frames: source.gif?.frameCount,
            durationMs: source.gif?.durationMs,
            loopCount: source.gif?.loopCount,
          },
          error: {
            stage: 'engine',
            code: error?.code ?? 'internal',
            message: String(error?.message ?? error),
          },
          wallMs: Math.round(performance.now() - started),
        });
      }
    }
    return results;
  });

  if (pageErrors.length > 0) {
    console.error('Browser errors during benchmark:', pageErrors);
  }
} finally {
  await browser.close();
  await server.close();
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`;
const report = {
  generatedAt: new Date().toISOString(),
  environment: {
    browser: 'Chrome (Playwright channel=chrome, headless)',
    worker: 'module Web Worker (src/media/media.worker.ts)',
    note: 'Timings are wall-clock in this environment and vary by machine. emerald-doom-synthetic.gif is an original synthetic stand-in for the owner\u2019s 240×240/48f/3s benchmark profile, not the owner\u2019s media. Since M2.1 every GIF row verifies pixel content against an independent reference compositor (tests/helpers/gifReference.ts) and small fixtures are cross-checked against Chrome ImageDecoder.',
  },
  rows,
};
const outPath = join(docsDir, 'm2-benchmarks.json');
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);

const header = ['Case', 'Source', 'Output', 'Frames', 'Duration', 'Time', 'Ratio', 'Target', 'Pixels', 'Notes'];
const lines = [
  `| ${header.join(' | ')} |`,
  `| ${header.map(() => '---').join(' | ')} |`,
];
for (const row of rows) {
  if (row.error) {
    lines.push(
      `| ${row.id} | ${row.file} | — | — | — | ${row.wallMs} ms | — | error:${row.error.code} | — | ${String(row.error.message).replace(/\|/g, '/').slice(0, 90)} |`,
    );
    continue;
  }
  const src = `${row.source.width}×${row.source.height} ${kb(row.source.size)}${row.source.frames ? ` · ${row.source.frames}f · ${(row.source.durationMs / 1000).toFixed(2)}s` : ''}`;
  const out = `${row.output.width}×${row.output.height} ${kb(row.output.size)}`;
  const frames = row.output.frames ? `${row.source.frames ?? '—'}→${row.output.frames}` : '—';
  const duration = row.output.durationMs ? `${(row.output.durationMs / 1000).toFixed(2)} s` : '—';
  const ratio = row.passthrough ? 'preserved' : `${row.compressionRatio >= 0 ? '−' : '+'}${Math.abs(Math.round(row.compressionRatio * 100))}%`;
  const target = row.targetMet ? 'met' : 'MISSED';
  const px = row.verify?.pixels;
  const pixelCell = px
    ? [
        px.comparable ? `${px.minExactPct}% exact · Δ${px.worstMeanAbsDiff}` : 'resized (not diffed)',
        px.noUnexpectedTransparency === true ? 'opaque' : px.noUnexpectedTransparency === false ? 'UNEXPECTED TRANSPARENCY' : '',
        px.transparentPreserved === false ? 'TRANSPARENCY LOST' : '',
        px.durationMatch && px.framesMatch ? '' : 'META MISMATCH',
        row.verify.referenceMatchesChrome === false ? 'REF≠CHROME' : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : row.verify?.valid
      ? 'magic ok'
      : '—';
  const notes = [
    row.passthrough ? 'pass-through' : '',
    row.output.frames && row.output.effectiveFps ? `${row.output.effectiveFps.toFixed(1)} fps` : '',
    row.tradeoffs.length ? row.tradeoffs.join(' ').replace(/\|/g, '/') : '',
  ]
    .filter(Boolean)
    .join(' · ')
    .slice(0, 140);
  const time = row.error ? `${row.wallMs} ms` : `${row.engineMs} ms`;
  lines.push(
    `| ${row.id} | ${src} | ${out} | ${frames} | ${duration} | ${time} | ${ratio} | ${target} | ${pixelCell} | ${notes} |`,
  );
}
console.log(lines.join('\n'));
console.log(`\nWrote ${outPath}`);
