import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const studioDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootDir = path.resolve(studioDir, '..');
const outDir = path.join(rootDir, 'screenshots');
const baseUrl = 'http://127.0.0.1:5173';

async function isServerUp() {
  try {
    const response = await fetch(baseUrl);
    return response.ok;
  } catch {
    return false;
  }
}

async function settle(page) {
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
  });
  await page.waitForFunction(
    () => Array.from(document.images).every((image) => image.complete),
    undefined,
    { timeout: 15000 },
  );
  // Give CSS transitions and image decoding one frame to settle.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function capture(browser, { name, viewport, deviceScaleFactor, isMobile, steps }) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor,
    isMobile,
    hasTouch: isMobile,
    locale: 'en-US',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto(`${baseUrl}/#/overview`);
  await page.waitForSelector('.page--overview');
  await page.waitForSelector('.now-card__title');
  await settle(page);

  const written = await steps(page, name);
  await context.close();
  if (errors.length > 0) {
    throw new Error(`Console errors while capturing ${name}:\n${errors.join('\n')}`);
  }
  return written;
}

async function shot(page, fileName) {
  const target = path.join(outDir, fileName);
  await settle(page);
  await page.screenshot({ path: target, fullPage: false });
  console.log(`  saved screenshots/${fileName}`);
  return fileName;
}

const fixtureFiles = {
  large: await fs.readFile(path.join(studioDir, 'tests/fixtures/large-1080.gif')),
  noisy: await fs.readFile(path.join(studioDir, 'tests/fixtures/noisy-240-over512.gif')),
};

async function openUploadDialog(page) {
  await page.locator('button[aria-label="Add media"]:visible').first().click();
  await page.locator('[data-testid="file-input"]').setInputFiles([
    { name: 'orbit-1080.gif', mimeType: 'image/gif', buffer: fixtureFiles.large },
    { name: 'noisy-loop.gif', mimeType: 'image/gif', buffer: fixtureFiles.noisy },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Not an image.') },
  ]);
  await page.waitForSelector('[data-testid="upload-row"]');
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="upload-row"]').length === 3,
  );
  // Wait for the browser-side media engine to finish optimising both GIFs so
  // the screenshot shows real output sizes and trade-offs.
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="upload-output"]').length === 2 &&
      document.querySelectorAll('[data-testid="upload-progress"]').length === 0,
    undefined,
    { timeout: 30000 },
  );
}

async function waitForEditor(page) {
  await page.waitForSelector('.editor-canvas');
  await page.waitForFunction(() => {
    const button = document.querySelector('[data-testid="editor-save"]');
    const output = document.querySelector('[data-testid="editor-output-preview"] img');
    return (
      button instanceof HTMLButtonElement &&
      !button.disabled &&
      output instanceof HTMLImageElement &&
      output.complete
    );
  });
}

async function captureDesktop(browser) {
  return capture(browser, {
    name: 'desktop',
    viewport: { width: 1440, height: 960 },
    deviceScaleFactor: 1,
    isMobile: false,
    steps: async (page) => {
      const files = [];
      files.push(await shot(page, 'desktop-overview.png'));

      await page.locator('a[href="#/library"]:visible').first().click();
      await page.waitForSelector('[data-testid="media-grid"]');
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="media-card"]').length === 5);
      files.push(await shot(page, 'desktop-library.png'));

      await openUploadDialog(page);
      files.push(await shot(page, 'desktop-upload.png'));
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();

      await page.goto(`${baseUrl}/#/editor?media=demo-mono-bloom`);
      await waitForEditor(page);
      files.push(await shot(page, 'desktop-editor.png'));

      await page.goto(`${baseUrl}/#/editor?media=demo-orbit-loop`);
      await waitForEditor(page);
      files.push(await shot(page, 'desktop-editor-gif.png'));

      await page.goto(`${baseUrl}/#/settings`);
      await page.waitForSelector('.page--settings');
      files.push(await shot(page, 'desktop-settings.png'));
      return files;
    },
  });
}

async function captureMobile(browser) {
  return capture(browser, {
    name: 'mobile',
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    steps: async (page) => {
      const files = [];
      files.push(await shot(page, 'mobile-overview.png'));

      await page.locator('a[href="#/library"]:visible').first().click();
      await page.waitForSelector('[data-testid="media-grid"]');
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="media-card"]').length === 5);
      files.push(await shot(page, 'mobile-library.png'));

      await openUploadDialog(page);
      files.push(await shot(page, 'mobile-upload.png'));
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();

      await page.goto(`${baseUrl}/#/editor?media=demo-mono-bloom`);
      await waitForEditor(page);
      files.push(await shot(page, 'mobile-editor.png'));

      await page.goto(`${baseUrl}/#/editor?media=demo-orbit-loop`);
      await waitForEditor(page);
      files.push(await shot(page, 'mobile-editor-gif.png'));

      await page.goto(`${baseUrl}/#/settings`);
      await page.waitForSelector('.page--settings');
      files.push(await shot(page, 'mobile-settings.png'));
      return files;
    },
  });
}

async function main() {
  await fs.mkdir(outDir, { recursive: true });

  let server = null;
  if (!(await isServerUp())) {
    console.log('Starting Vite dev server for screenshots…');
    server = await createServer({
      root: studioDir,
      logLevel: 'warn',
      server: { host: '127.0.0.1', port: 5173, strictPort: true },
    });
    await server.listen();
  } else {
    console.log('Using the dev server already running on 127.0.0.1:5173.');
  }

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    console.log('Capturing desktop screenshots (1440×960)…');
    await captureDesktop(browser);
    console.log('Capturing mobile screenshots (390×844 @2x)…');
    await captureMobile(browser);
    console.log(`Done. Screenshots written to ${outDir}`);
  } finally {
    await browser.close();
    if (server) await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
