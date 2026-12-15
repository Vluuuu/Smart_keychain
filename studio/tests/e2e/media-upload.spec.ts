import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mediaCards, openApp, openUpload, trackErrors } from './helpers';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(here, '../fixtures');
const fixture = (name: string) => fs.readFileSync(path.join(fixturesDir, name));

test.describe('M2 media pipeline (upload)', () => {
  test('optimises photos and GIFs for 240 × 240 / 512 KB before adding and persists them', async ({ page }) => {
    test.setTimeout(90_000);
    const errors = trackErrors(page);
    await openApp(page, '#/library');
    await expect(mediaCards(page)).toHaveCount(5);

    const dialog = await openUpload(page, [
      { name: 'emerald-doom-synthetic.gif', mimeType: 'image/gif', buffer: fixture('emerald-doom-synthetic.gif') },
      { name: 'large-1080.gif', mimeType: 'image/gif', buffer: fixture('large-1080.gif') },
      { name: 'noisy-240-over512.gif', mimeType: 'image/gif', buffer: fixture('noisy-240-over512.gif') },
      { name: 'variable-delays.gif', mimeType: 'image/gif', buffer: fixture('variable-delays.gif') },
      { name: 'transparent-240.gif', mimeType: 'image/gif', buffer: fixture('transparent-240.gif') },
      { name: 'partial-disposal-finite.gif', mimeType: 'image/gif', buffer: fixture('partial-disposal-finite.gif') },
      { name: 'high-frame-count.gif', mimeType: 'image/gif', buffer: fixture('high-frame-count.gif') },
      { name: 'photo-large.jpg', mimeType: 'image/jpeg', buffer: fixture('photo-large.jpg') },
      { name: 'photo-large.png', mimeType: 'image/png', buffer: fixture('photo-large.png') },
      { name: 'photo-pixel-96.png', mimeType: 'image/png', buffer: fixture('photo-pixel-96.png') },
      { name: 'photo-alpha.png', mimeType: 'image/png', buffer: fixture('photo-alpha.png') },
    ]);

    const rows = dialog.getByTestId('upload-row');
    await expect(rows).toHaveCount(11);

    // Nothing is saved to the simulator library while processing is running.
    await expect(mediaCards(page)).toHaveCount(5);

    // Every file is decoded, transformed and encoded before it can be added.
    await expect(dialog.getByTestId('upload-output')).toHaveCount(11, { timeout: 60_000 });
    await expect(dialog.getByTestId('upload-add-button')).toBeEnabled();

    // 1. Small compliant 240×240 GIF: original bytes preserved.
    await expect(rows.nth(0).getByTestId('upload-output')).toContainText('GIF · 240 × 240 · 105 KB');
    await expect(rows.nth(0).getByTestId('upload-output')).toContainText('Original kept');
    await expect(rows.nth(0)).toContainText('48 frames · 3.0 s · 16.0 FPS · loops ∞');

    // 2. Large 1080×1080 GIF: downscaled and re-encoded under the target.
    await expect(rows.nth(1)).toContainText('GIF · 1080 × 1080 · 24 frames · 1.4 s · loops ∞ · 927 KB');
    await expect(rows.nth(1).getByTestId('upload-output')).toContainText('GIF · 240 × 240 · 249 KB');
    await expect(rows.nth(1).getByTestId('upload-output')).toContainText('73% smaller');
    await expect(rows.nth(1)).toContainText('24 frames · 1.4 s · 16.7 FPS · loops ∞');

    // 3. GIF over the 512 KB device limit: auto-tuned with reported trade-offs.
    await expect(rows.nth(2).getByTestId('upload-output')).toContainText('GIF · 240 × 240 · 446 KB');
    await expect(rows.nth(2).getByTestId('upload-output')).toContainText('52% smaller');
    await expect(rows.nth(2)).toContainText('13 frames · 1.3 s · 10.2 FPS · loops ∞');
    await expect(rows.nth(2)).toContainText('Palette reduced');
    await expect(rows.nth(2)).toContainText('Frame rate reduced');

    // 4. Variable frame durations keep their total duration.
    await expect(rows.nth(3).getByTestId('upload-output')).toContainText('GIF · 240 × 240 · 7.6 KB');
    await expect(rows.nth(3)).toContainText('6 frames · 800 ms · 7.5 FPS · loops ∞');

    // 5. Transparent GIF passes through with transparency intact.
    await expect(rows.nth(4).getByTestId('upload-output')).toContainText('Original kept');
    await expect(rows.nth(4)).toContainText('8 frames · 800 ms · 10.0 FPS · loops ∞');

    // 6. Partial frames with mixed disposal modes and a finite loop count.
    await expect(rows.nth(5).getByTestId('upload-output')).toContainText('Original kept');
    await expect(rows.nth(5)).toContainText('8 frames · 960 ms · 8.3 FPS · loops 2×');

    // 7. High frame count GIF (200 frames) stays valid and compliant.
    await expect(rows.nth(6).getByTestId('upload-output')).toContainText('Original kept');
    await expect(rows.nth(6)).toContainText('200 frames · 4.0 s · 50.0 FPS · loops ∞');

    // 8. Large JPG and PNG photos are resized to 240×240.
    await expect(rows.nth(7)).toContainText('JPG · 1600 × 1200 · 753 KB');
    await expect(rows.nth(7).getByTestId('upload-output')).toContainText('JPG · 240 × 240 · 9.2 KB');
    await expect(rows.nth(7).getByTestId('upload-output')).toContainText('99% smaller');
    await expect(rows.nth(8)).toContainText('PNG · 1080 × 1080 · 2.41 MB');
    await expect(rows.nth(8).getByTestId('upload-output')).toContainText('PNG · 240 × 240 · 122 KB');
    await expect(rows.nth(8).getByTestId('upload-output')).toContainText('95% smaller');

    // 9. Small pixel art PNG upscales to 240×240 (smooth mode grows the file).
    await expect(rows.nth(9).getByTestId('upload-output')).toContainText('PNG · 240 × 240');
    await expect(rows.nth(9).getByTestId('upload-output')).toContainText('larger');
    await expect(rows.nth(10).getByTestId('upload-output')).toContainText('PNG · 240 × 240 · 37.9 KB');
    await expect(rows.nth(10).getByTestId('upload-output')).toContainText('larger');

    await expect(dialog.locator('.upload__summary')).toContainText('11 of 11 valid files ready to add');
    await expect(dialog.getByTestId('upload-add-button')).toContainText(/Add 11 items ·/);

    // Friendly names for the two photo-large files.
    await dialog.getByLabel('Name for photo-large.jpg').fill('Photo Large JPG');
    await dialog.getByLabel('Name for photo-large.png').fill('Photo Large PNG');

    await dialog.getByTestId('upload-add-button').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/11 items added to the simulator library/)).toBeVisible();
    await expect(mediaCards(page)).toHaveCount(16);

    // Stored items report the optimised 240×240 metadata.
    await expect(page.locator('[data-media-name="emerald-doom-synthetic"] .media-card__meta')).toHaveText(
      '240×240 · 3.0 s · 105 KB',
    );
    await expect(page.locator('[data-media-name="large-1080"] .media-card__meta')).toHaveText(
      '240×240 · 1.4 s · 249 KB',
    );
    await expect(page.locator('[data-media-name="noisy-240-over512"] .media-card__meta')).toHaveText(
      '240×240 · 1.3 s · 446 KB',
    );
    await expect(page.locator('[data-media-name="partial-disposal-finite"] .media-card__meta')).toHaveText(
      '240×240 · 960 ms · 5.2 KB',
    );
    await expect(page.locator('[data-media-name="Photo Large JPG"] .media-card__meta')).toHaveText(
      '240×240 · 9.2 KB',
    );
    await expect(page.locator('[data-media-name="Photo Large PNG"] .media-card__meta')).toHaveText(
      '240×240 · 122 KB',
    );

    // Everything survives a reload, and the saved GIFs decode in the editor.
    await page.reload();
    await expect(page.locator('.conn-pill')).toBeVisible();
    await expect(mediaCards(page)).toHaveCount(16);
    await page.getByRole('button', { name: 'Edit emerald-doom-synthetic' }).click();
    await expect(page.getByTestId('editor-save')).toBeEnabled({ timeout: 20_000 });
    await expect(
      page.getByRole('img', { name: 'emerald-doom-synthetic original preview' }),
    ).toBeVisible();
    await expect(
      page
        .getByTestId('editor-output-preview')
        .getByRole('img', { name: 'emerald-doom-synthetic optimized 240 × 240 output preview' }),
    ).toBeVisible();
    await expect(page.getByTestId('stat-frames')).toHaveText('48');
    await expect(page.getByTestId('stat-duration')).toHaveText('3.0 s');
    await expect(page.getByTestId('stat-fps')).toHaveText('16.0');
    await expect(page.getByTestId('stat-compression')).toHaveText('Original bytes kept');

    expect(errors).toEqual([]);
  });

  test('blocks corrupt, malformed, oversized-memory and too-many-frame inputs with clear reasons', async ({ page }) => {
    test.setTimeout(60_000);
    const errors = trackErrors(page);
    await openApp(page, '#/library');

    const dialog = await openUpload(page, [
      { name: 'corrupt.gif', mimeType: 'image/gif', buffer: fixture('corrupt.gif') },
      { name: 'truncated.gif', mimeType: 'image/gif', buffer: fixture('truncated.gif') },
      { name: 'oversized-memory.gif', mimeType: 'image/gif', buffer: fixture('oversized-memory.gif') },
      { name: 'too-many-frames.gif', mimeType: 'image/gif', buffer: fixture('too-many-frames.gif') },
      { name: 'photo-too-wide.png', mimeType: 'image/png', buffer: fixture('photo-too-wide.png') },
      { name: 'photo-corrupt.jpg', mimeType: 'image/jpeg', buffer: fixture('photo-corrupt.jpg') },
    ]);

    const rows = dialog.getByTestId('upload-row');
    await expect(rows).toHaveCount(6);
    await expect(dialog.locator('.chip--danger')).toHaveCount(6);
    await expect(rows.nth(0)).toContainText(/GIF could not be read/);
    await expect(rows.nth(1)).toContainText(/GIF could not be read|The GIF could not be decoded/);
    await expect(rows.nth(2)).toContainText('working memory (limit 320 MB)');
    await expect(rows.nth(3)).toContainText('The browser processing limit is 1200 frames.');
    await expect(rows.nth(4)).toContainText('5000 × 200 are outside the supported range (up to 4096 px)');
    await expect(rows.nth(5)).toContainText('The image could not be decoded');

    await expect(dialog.locator('.upload__summary')).toContainText(
      'No valid files are ready to add · 6 blocked',
    );
    await expect(dialog.getByTestId('upload-add-button')).toBeDisabled();
    await expect(dialog.getByTestId('upload-add-button')).toHaveText('Nothing to add');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(mediaCards(page)).toHaveCount(5);

    expect(errors).toEqual([]);
  });

  test('stops processing on request, marks remaining files cancelled and can retry one', async ({ page }) => {
    test.setTimeout(60_000);
    const errors = trackErrors(page);
    await openApp(page, '#/library');

    const large = fixture('large-1080.gif');
    const noisy = fixture('noisy-240-over512.gif');
    const dialog = await openUpload(page, [
      { name: 'large-1.gif', mimeType: 'image/gif', buffer: large },
      { name: 'noisy-1.gif', mimeType: 'image/gif', buffer: noisy },
      { name: 'large-2.gif', mimeType: 'image/gif', buffer: large },
      { name: 'noisy-2.gif', mimeType: 'image/gif', buffer: noisy },
    ]);

    // Stop while the worker is busy with the first heavy GIF.
    const stop = dialog.getByTestId('upload-cancel-processing');
    await expect(stop).toBeVisible();
    await stop.click();

    await expect(dialog.locator('.upload__summary')).toContainText(/failed/);
    const rows = dialog.getByTestId('upload-row');
    await expect
      .poll(async () => {
        let count = 0;
        for (let index = 0; index < 4; index += 1) {
          if ((await rows.nth(index).innerText()).includes('Processing cancelled.')) count += 1;
        }
        return count;
      })
      .toBeGreaterThan(0);

    // Retry the first cancelled row; it should finish and become addable.
    let cancelledIndex = -1;
    for (let index = 0; index < 4; index += 1) {
      if ((await rows.nth(index).innerText()).includes('Processing cancelled.')) {
        cancelledIndex = index;
        break;
      }
    }
    expect(cancelledIndex).toBeGreaterThanOrEqual(0);
    const retryRow = rows.nth(cancelledIndex);
    await retryRow.getByRole('button', { name: 'Retry' }).click();
    await expect(retryRow.getByTestId('upload-output')).toContainText('GIF · 240 × 240', {
      timeout: 30_000,
    });
    await expect(dialog.getByTestId('upload-add-button')).toBeEnabled();
    await expect(dialog.getByTestId('upload-add-button')).toContainText(/Add \d+ item/);

    // Closing without adding leaves the library untouched.
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(mediaCards(page)).toHaveCount(5);

    expect(errors).toEqual([]);
  });

  test('excludes optimised files that no longer fit the 2 MB simulator budget', async ({ page }) => {
    test.setTimeout(60_000);
    const errors = trackErrors(page);
    await openApp(page, '#/library');

    const noisy = fixture('noisy-240-over512.gif');
    const dialog = await openUpload(page, [
      { name: 'noisy-a.gif', mimeType: 'image/gif', buffer: noisy },
      { name: 'noisy-b.gif', mimeType: 'image/gif', buffer: noisy },
      { name: 'noisy-c.gif', mimeType: 'image/gif', buffer: noisy },
      { name: 'noisy-d.gif', mimeType: 'image/gif', buffer: noisy },
    ]);

    const rows = dialog.getByTestId('upload-row');
    await expect(dialog.getByTestId('upload-output')).toHaveCount(4, { timeout: 45_000 });

    // Each optimised copy is 446 KB; only three fit in the remaining ~1.67 MB.
    await expect(dialog.locator('.upload__summary')).toContainText('3 of 4 valid files ready to add');
    await expect(dialog.locator('.upload__summary')).toContainText("1 won't fit");
    await expect(rows.nth(3)).toContainText('Not enough simulator storage.');
    await expect(rows.nth(3)).toContainText('Uncheck another item to make room.');
    await expect(rows.nth(3)).toContainText('No room');
    await expect(dialog.getByTestId('upload-add-button')).toContainText(/Add 3 items ·/);

    await dialog.getByTestId('upload-add-button').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/3 items added to the simulator library/)).toBeVisible();
    await expect(mediaCards(page)).toHaveCount(8);

    await page.reload();
    await expect(page.locator('.conn-pill')).toBeVisible();
    await expect(mediaCards(page)).toHaveCount(8);

    expect(errors).toEqual([]);
  });
});
