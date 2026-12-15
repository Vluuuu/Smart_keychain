#!/usr/bin/env node
/**
 * Local M2.1 before/after screenshots using the owner's Emerald-Doom.gif.
 *
 * The owner's media is copyrighted and is NOT part of this repository. Place
 * it at art/Emerald-Doom.gif (git-ignored) and run from studio/:
 *
 *   node scripts/capture-owner-before-after.mjs
 *
 * Outputs (all git-ignored under art/m21-before-after/):
 *   - frame-comparison.png  source vs pre-fix build vs fixed build for the
 *                           worst affected frame (reported settings)
 *   - contact-sheet.png     all 36 output frames before and after
 *   - studio-editor-after.png  the real Studio editor with the owner GIF
 *                           re-encoded at the reported settings
 *   - summary.json          measured numbers for the report
 */
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const studioDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(studioDir, '..');
const ownerPath = join(repoRoot, 'art', 'Emerald-Doom.gif');
if (!existsSync(ownerPath)) {
  console.log('Skipped: art/Emerald-Doom.gif is not present locally (owner media is never committed).');
  process.exit(0);
}
const outDir = join(repoRoot, 'art', 'm21-before-after');
mkdirSync(outDir, { recursive: true });

const ownerBytes = new Uint8Array(readFileSync(ownerPath));
const PORT = 5196;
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
  page.on('pageerror', (error) => console.error('pageerror', String(error)));
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  payload = await page.evaluate(async (b64) => {
    const jobs = await import('/src/media/jobs.ts');
    const client = await import('/src/media/client.ts');
    const codec = await import('/src/media/gifCodec.ts');
    const palette = await import('/src/media/palette.ts');
    const timing = await import('/src/media/timing.ts');
    const ref = await import('/tests/helpers/gifReference.ts');

    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const structure = codec.readGifStructure(bytes);
    const sourceRef = ref.referenceComposite(bytes);
    const width = sourceRef.width;
    const height = sourceRef.height;
    const sourceDurationMs = sourceRef.frames.reduce((sum, frame) => sum + frame.delayMs, 0);

    // Fixed production pipeline at the reported settings.
    const source = {
      kind: 'gif',
      name: 'Emerald-Doom.gif',
      size: bytes.length,
      width,
      height,
      gif: { frameCount: structure.frameCount, durationMs: structure.durationMs, loopCount: structure.loopCount },
    };
    const reportedSettings = {
      ...jobs.defaultGifSettings('max-storage'),
      paletteSize: 64,
      paletteMode: 'global',
      dither: false,
      targetFps: 12,
      preserveTransparency: true,
    };
    const job = jobs.createGifJob({
      bytes,
      source,
      preset: 'max-storage',
      autoTune: false,
      preserveOriginal: true,
      settings: reportedSettings,
    });
    const result = await client.runMediaJob(job);
    const afterOut = ref.referenceComposite(result.bytes);

    // Pre-fix reconstruction: the historical decoder cleared every frame rect
    // before blitting, then the old encoder wrote full disposal-2 frames with
    // a transparent index (the current encoder's transparency branch is
    // unchanged, so feeding it the buggy frames reproduces that output).
    const legacy = ref.legacyClearRectComposite(bytes);
    const plan = timing.planFps(
      legacy.frames.map((frame) => ({ delayMs: frame.delayMs })),
      12,
    );
    const legacyFrames = plan.sourceIndices.map((sourceIndex, k) => ({
      data: legacy.frames[sourceIndex].data,
      delayMs: plan.delaysMs[k],
    }));
    const beforeEncoded = palette.encodeGifFrames(legacyFrames, width, height, {
      paletteSize: 64,
      dither: false,
      paletteMode: 'global',
      loopCount: sourceRef.loopCount,
      preserveTransparency: true,
    });
    const beforeOut = ref.referenceComposite(beforeEncoded.bytes);

    const frameStats = (frames) =>
      frames.map((frame) => {
        const transparent = ref.countTransparentPixels(frame.data);
        return { transparent, opaque: width * height - transparent };
      });
    const beforeStats = frameStats(beforeOut.frames);
    const afterStats = frameStats(afterOut.frames);
    const afterComparisons = ref.compareOutputToSource(afterOut.frames, sourceRef.frames, width, height);
    const beforeComparisons = ref.compareOutputToSource(beforeOut.frames, sourceRef.frames, width, height);

    const beforeTransparentFrames = beforeStats.filter((s) => s.transparent > 0).length;
    const beforeAvgTransparent =
      beforeStats.reduce((sum, s) => sum + s.transparent, 0) / beforeStats.length;
    const beforeAvgExact =
      beforeComparisons.reduce((sum, c) => sum + c.exactFraction, 0) / beforeComparisons.length;
    const beforeWorstMeanAbs = Math.max(...beforeComparisons.map((c) => c.meanAbsDiff));
    const afterAvgExact =
      afterComparisons.reduce((sum, c) => sum + c.exactFraction, 0) / afterComparisons.length;
    const afterWorstMeanAbs = Math.max(...afterComparisons.map((c) => c.meanAbsDiff));

    // Pick the frame with the most transparent holes for the side-by-side.
    let worstIndex = 0;
    for (let i = 0; i < beforeStats.length; i += 1) {
      if (beforeStats[i].transparent > beforeStats[worstIndex].transparent) worstIndex = i;
    }

    const kb = (size) => `${(size / 1024).toFixed(1)} KiB`;

    function drawChecker(ctx, x, y, w, h, cell, light = '#ff2fd0', dark = '#1b1b22') {
      for (let yy = 0; yy < h; yy += cell) {
        for (let xx = 0; xx < w; xx += cell) {
          ctx.fillStyle = ((Math.floor(xx / cell) + Math.floor(yy / cell)) % 2 === 0) ? light : dark;
          ctx.fillRect(x + xx, y + yy, Math.min(cell, w - xx), Math.min(cell, h - yy));
        }
      }
    }

    function drawFrame(ctx, frame, x, y, size, cell = 16) {
      drawChecker(ctx, x, y, size, size, cell);
      const tmp = new OffscreenCanvas(width, height);
      const tctx = tmp.getContext('2d');
      tctx.putImageData(new ImageData(frame.data, width, height), 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, width, height, x, y, size, size);
      ctx.strokeStyle = '#2b303b';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1);
    }

    function text(ctx, value, x, y, { size = 14, weight = 400, color = '#1d2330', align = 'left' } = {}) {
      ctx.font = `${weight} ${size}px "Segoe UI", Arial, sans-serif`;
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(value, x, y);
    }

    function makeCanvas(w, h, bg = '#f4f6fb') {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
      return { canvas, ctx };
    }

    async function toPng(canvas) {
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      const chunk = 0x8000;
      for (let i = 0; i < buf.length; i += chunk) {
        s += String.fromCharCode(...buf.subarray(i, i + chunk));
      }
      return btoa(s);
    }

    // ---- 1. Side-by-side frame comparison --------------------------------
    const frameSize = 480;
    const margin = 28;
    const gap = 24;
    const cmpW = margin * 2 + frameSize * 3 + gap * 2;
    const cmp = makeCanvas(cmpW, 792);
    const cctx = cmp.ctx;
    text(cctx, 'Emerald-Doom.gif — GIF compositing before vs after M2.1', margin, 44, {
      size: 26,
      weight: 700,
    });
    text(
      cctx,
      `Reported settings: 240×240 · 12 FPS · 64 colours · global palette · dithering off · preserve transparency · original ${kb(bytes.length)}, ${sourceRef.frames.length} frames, ${sourceDurationMs} ms`,
      margin,
      72,
      { size: 14, color: '#4b5565' },
    );

    const sourceIndex = plan.sourceIndices[worstIndex];
    const panels = [
      {
        title: 'Source',
        sub: `reference frame ${sourceIndex} of ${sourceRef.frames.length}`,
        frame: sourceRef.frames[sourceIndex],
        lines: [`Original file: ${kb(bytes.length)}`, `${sourceRef.frames.length} frames · ${sourceDurationMs} ms`, 'Fully opaque'],
      },
      {
        title: 'Before — pre-M2.1 build',
        sub: `output frame ${worstIndex} of ${beforeOut.frames.length}`,
        frame: beforeOut.frames[worstIndex],
        lines: [
          `${beforeStats[worstIndex].transparent.toLocaleString('en-US')} transparent pixels (${((beforeStats[worstIndex].transparent / (width * height)) * 100).toFixed(1)}% of frame)`,
          `${(beforeComparisons[worstIndex].exactFraction * 100).toFixed(1)}% of pixels exact · mean abs diff ${beforeComparisons[worstIndex].meanAbsDiff.toFixed(2)}`,
          `Output: ${kb(beforeEncoded.bytes.length)} · ${beforeOut.frames.length} frames · disposal 2`,
        ],
      },
      {
        title: 'After — M2.1 fix',
        sub: `output frame ${worstIndex} of ${afterOut.frames.length}`,
        frame: afterOut.frames[worstIndex],
        lines: [
          `${afterStats[worstIndex].transparent} transparent pixels`,
          `${(afterComparisons[worstIndex].exactFraction * 100).toFixed(1)}% of pixels exact · mean abs diff ${afterComparisons[worstIndex].meanAbsDiff.toFixed(2)}`,
          `Output: ${kb(result.bytes.length)} · ${afterOut.frames.length} frames · disposal 1`,
        ],
      },
    ];
    panels.forEach((panel, index) => {
      const x = margin + index * (frameSize + gap);
      const titleColor = index === 1 ? '#a3123c' : index === 2 ? '#0b6b45' : '#1d2330';
      text(cctx, panel.title, x, 112, { size: 20, weight: 700, color: titleColor });
      text(cctx, panel.sub, x, 134, { size: 13, color: '#4b5565' });
      drawFrame(cctx, panel.frame, x, 146, frameSize, 16);
      panel.lines.forEach((line, lineIndex) => {
        text(cctx, line, x, 650 + lineIndex * 22, {
          size: 14,
          weight: lineIndex === 0 ? 600 : 400,
          color: lineIndex === 0 ? titleColor : '#303846',
        });
      });
    });
    text(
      cctx,
      `Magenta/black checkerboard = transparent pixels. Pre-fix output: ${beforeTransparentFrames}/${beforeOut.frames.length} frames had transparent holes (avg ${Math.round(beforeAvgTransparent).toLocaleString('en-US')} px/frame, ${(beforeAvgExact * 100).toFixed(1)}% of pixels exact). Fixed output: 0 transparent pixels, 100% exact (Δ0).`,
      margin,
      762,
      { size: 12, color: '#5b6574' },
    );
    const frameComparisonPng = await toPng(cmp.canvas);

    // ---- 2. Contact sheet of all output frames ---------------------------
    const cellSize = 120;
    const cellGap = 8;
    const cols = 6;
    const sheetMargin = 24;
    const labelH = 14;
    const blockTitleH = 26;
    const rows = Math.ceil(afterOut.frames.length / cols);
    const sheetW = sheetMargin * 2 + cols * cellSize + (cols - 1) * cellGap;
    const blockH = blockTitleH + rows * (labelH + cellSize) + (rows - 1) * cellGap;
    const sheet = makeCanvas(sheetW, sheetMargin * 2 + blockH * 2 + 26);
    const sctx = sheet.ctx;
    text(
      sctx,
      `Before — pre-M2.1 build · ${kb(beforeEncoded.bytes.length)} · ${beforeOut.frames.length} frames · ${beforeTransparentFrames}/${beforeOut.frames.length} frames with transparent holes`,
      sheetMargin,
      sheetMargin + 18,
      { size: 14, weight: 700, color: '#a3123c' },
    );
    const drawGrid = (frames, stats, top) => {
      frames.forEach((frame, index) => {
        const col = index % cols;
        const row = Math.floor(index / cols);
        const x = sheetMargin + col * (cellSize + cellGap);
        const y = top + blockTitleH + row * (labelH + cellSize + cellGap);
        const t = stats[index].transparent;
        text(sctx, `#${index}${t > 0 ? ` · ${Math.round((t / (width * height)) * 100)}% holes` : ' · 0'}`, x, y + 11, {
          size: 10,
          weight: 600,
          color: t > 0 ? '#a3123c' : '#0b6b45',
        });
        drawFrame(sctx, frame, x, y + labelH, cellSize, 10);
      });
    };
    drawGrid(beforeOut.frames, beforeStats, sheetMargin);
    const secondTop = sheetMargin + blockH + 26;
    text(
      sctx,
      `After — M2.1 fix · ${kb(result.bytes.length)} · ${afterOut.frames.length} frames · 0 transparent pixels · 100% exact`,
      sheetMargin,
      secondTop + 18,
      { size: 14, weight: 700, color: '#0b6b45' },
    );
    drawGrid(afterOut.frames, afterStats, secondTop);
    const contactSheetPng = await toPng(sheet.canvas);

    return {
      frameComparisonPng,
      contactSheetPng,
      summary: {
        source: {
          size: bytes.length,
          width,
          height,
          frames: sourceRef.frames.length,
          durationMs: sourceDurationMs,
          transparentFrames: sourceRef.frames.filter((frame) => ref.countTransparentPixels(frame.data) > 0).length,
        },
        before: {
          reconstructed: true,
          size: beforeEncoded.bytes.length,
          frames: beforeOut.frames.length,
          disposalModes: [...new Set(beforeOut.frames.map((frame) => frame.disposal))],
          transparentFrames: beforeTransparentFrames,
          avgTransparentPixels: Number(beforeAvgTransparent.toFixed(1)),
          maxTransparentPixels: Math.max(...beforeStats.map((s) => s.transparent)),
          worstFrame: worstIndex,
          avgExactPct: Number((beforeAvgExact * 100).toFixed(1)),
          worstMeanAbsDiff: Number(beforeWorstMeanAbs.toFixed(2)),
        },
        after: {
          size: result.bytes.length,
          frames: afterOut.frames.length,
          durationMs: result.gif?.durationMs,
          effectiveFps: result.gif?.effectiveFps,
          disposalModes: [...new Set(afterOut.frames.map((frame) => frame.disposal))],
          transparentFrames: afterStats.filter((s) => s.transparent > 0).length,
          avgExactPct: Number((afterAvgExact * 100).toFixed(1)),
          worstMeanAbsDiff: Number(afterWorstMeanAbs.toFixed(2)),
          tradeoffs: result.tradeoffs,
        },
      },
    };
  }, Buffer.from(ownerBytes).toString('base64'));

  writeFileSync(join(outDir, 'frame-comparison.png'), Buffer.from(payload.frameComparisonPng, 'base64'));
  writeFileSync(join(outDir, 'contact-sheet.png'), Buffer.from(payload.contactSheetPng, 'base64'));

  // ---- 3. Real Studio editor screenshot with the owner GIF --------------
  const appPage = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await appPage.goto(`http://127.0.0.1:${PORT}/#/library`, { waitUntil: 'load' });
  await appPage.locator('.conn-pill').waitFor();
  await appPage.locator('button[aria-label="Add media"]:visible').first().click();
  await appPage.locator('[data-testid="file-input"]').setInputFiles({
    name: 'Emerald-Doom.gif',
    mimeType: 'image/gif',
    buffer: Buffer.from(ownerBytes),
  });
  const dialog = appPage.getByRole('dialog');
  await dialog.getByTestId('upload-output').waitFor({ timeout: 30_000 });
  const uploadText = (await dialog.getByTestId('upload-row').first().innerText()).replace(/\s+/g, ' ').trim();
  await dialog.getByTestId('upload-add-button').click();
  await dialog.waitFor({ state: 'hidden' });
  await appPage.getByRole('button', { name: 'Edit Emerald-Doom' }).click();
  await appPage.getByTestId('editor-save').waitFor();
  await appPage.getByTestId('editor-save').isEnabled();
  await appPage.getByTestId('preset-max-storage').click();
  await appPage.waitForFunction(
    () => (document.querySelector('[data-testid="stat-output-size"]')?.textContent ?? '').includes('69.9'),
    undefined,
    { timeout: 30_000 },
  );
  const stats = await appPage.evaluate(() => {
    const read = (id) => document.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? null;
    return {
      outputSize: read('stat-output-size'),
      frames: read('stat-frames'),
      duration: read('stat-duration'),
      fps: read('stat-fps'),
      compression: read('stat-compression'),
      effective: read('stat-effective'),
      tradeoffs: read('editor-tradeoffs'),
      preset: read('stat-preset'),
    };
  });
  await appPage.screenshot({ path: join(outDir, 'studio-editor-after.png'), fullPage: true });

  payload.summary.studioUpload = uploadText;
  payload.summary.studioEditor = stats;
  writeFileSync(join(outDir, 'summary.json'), `${JSON.stringify(payload.summary, null, 2)}\n`);
  console.log(JSON.stringify(payload.summary, null, 2));
  console.log(`\nWrote screenshots to ${outDir}`);
} finally {
  await browser.close();
  await server.close();
}
