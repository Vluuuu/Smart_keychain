import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  mediaCards,
  openApp,
  openUpload,
  parseSizeLabel,
  setRangeInput,
  trackErrors,
} from './helpers';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(here, '../fixtures');
const fixture = (name: string) => fs.readFileSync(path.join(fixturesDir, name));

test.describe('Media Editor', () => {
  test('optimises a compliant photo byte-for-byte, frames it and saves a 240 × 240 copy that survives reload', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await openApp(page, '#/library');

    const originalCard = page.locator('[data-media-id="demo-mono-bloom"]');
    const metaBefore = (await originalCard.locator('.media-card__meta').textContent())?.trim() ?? '';
    expect(metaBefore).toBe('240×240 · 32.1 KB');

    await page.getByRole('button', { name: 'Edit Mono Bloom' }).click();
    await expect(page).toHaveURL(/#\/editor\?media=demo-mono-bloom/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Frame it for 240 × 240.');

    const canvas = page.locator('.editor-canvas');
    await expect(canvas).toBeVisible();
    const save = page.getByTestId('editor-save');
    await expect(save).toBeEnabled();

    // Before / after previews show the real encoded output, not a mock.
    await expect(page.getByRole('img', { name: 'Mono Bloom original preview' })).toBeVisible();
    await expect(
      page
        .getByTestId('editor-output-preview')
        .getByRole('img', { name: 'Mono Bloom optimized 240 × 240 output preview' }),
    ).toBeVisible();
    await expect(page.getByTestId('editor-output-caption')).toHaveText('240 × 240 · 32.1 KB');

    // A compliant source keeps its exact bytes.
    await expect(page.getByTestId('stat-original-resolution')).toHaveText('240 × 240');
    await expect(page.getByTestId('stat-output-resolution')).toHaveText('240 × 240');
    await expect(page.getByTestId('stat-original-size')).toHaveText('32.1 KB');
    await expect(page.getByTestId('stat-output-size')).toHaveText('32.1 KB');
    await expect(page.getByTestId('stat-compression')).toHaveText('Original bytes kept');
    await expect(page.getByTestId('stat-preset')).toHaveText('Balanced');
    await expect(page.getByTestId('stat-resample')).toHaveText('Smooth (photo)');
    await expect(page.getByTestId('stat-processing')).toContainText('Preserved');

    // Rotating forces a real re-encode; the output size updates.
    const readout = page.locator('.control-readout');
    await expect(readout).toHaveText('0°');
    await page.getByRole('button', { name: 'Right 90°' }).click();
    await expect(readout).toHaveText('90°');
    await expect(page.getByTestId('stat-processing')).toContainText(/attempt/);
    await expect(save).toBeEnabled();
    await expect(page.getByTestId('stat-compression')).not.toHaveText('Original bytes kept');
    await expect(page.getByTestId('stat-output-size')).not.toHaveText('32.1 KB');

    // Fit inside letterboxes onto the background colour.
    const framing = page.getByRole('group', { name: 'Framing mode' });
    await framing.getByRole('button', { name: 'Fit inside' }).click();
    await expect(framing.getByRole('button', { name: 'Fit inside' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(save).toBeEnabled();

    // Reset restores defaults and the pass-through result.
    await page.getByTestId('editor-reset').click();
    await expect(readout).toHaveText('0°');
    await expect(framing.getByRole('button', { name: 'Fill square' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('stat-compression')).toHaveText('Original bytes kept');
    await expect(save).toBeEnabled();

    // Zoom via keyboard, rotate the other way, and switch to nearest-neighbour pixel art.
    const zoom = page.getByLabel('Zoom');
    await zoom.focus();
    await zoom.press('End');
    await expect(zoom).toHaveValue('300');
    await page.getByRole('button', { name: 'Left 90°' }).click();
    await expect(readout).toHaveText('270°');
    const rendering = page.getByRole('group', { name: 'Rendering mode' });
    await rendering.getByRole('button', { name: 'Pixel art' }).click();
    await expect(page.getByTestId('stat-resample')).toHaveText('Pixel art (nearest)');
    await expect(canvas).toHaveClass(/is-pixel/);
    await expect(page.getByTestId('stat-processing')).toContainText(/attempt/);
    await expect(save).toBeEnabled();

    // Save as a new copy; the original library item stays untouched.
    await expect(page.getByTestId('editor-copy-name')).toHaveValue('Mono Bloom 240');
    await save.click();
    await expect(
      page.getByText(/Saved a 240 × 240 PNG copy as “Mono Bloom 240”/),
    ).toBeVisible();

    await page.locator('a[href="#/library"]:visible').first().click();
    await expect(page).toHaveURL(/#\/library/);
    await expect(mediaCards(page)).toHaveCount(6);
    const updatedOriginal = page.locator('[data-media-id="demo-mono-bloom"]');
    await expect(updatedOriginal).toHaveCount(1);
    expect((await updatedOriginal.locator('.media-card__meta').textContent())?.trim()).toBe(metaBefore);
    const copyCard = page.locator('[data-media-name="Mono Bloom 240"]');
    await expect(copyCard).toHaveCount(1);
    const copyMeta = (await copyCard.locator('.media-card__meta').textContent())?.trim() ?? '';
    expect(copyMeta).toContain('240×240');
    expect(copyMeta).toMatch(/KB$/);

    // The new copy and the original survive a reload.
    await page.reload();
    await expect(page.locator('.conn-pill')).toBeVisible();
    await expect(mediaCards(page)).toHaveCount(6);
    await expect(page.locator('[data-media-id="demo-mono-bloom"]')).toHaveCount(1);
    const persistedCopy = page.locator('[data-media-name="Mono Bloom 240"]');
    await expect(persistedCopy).toHaveCount(1);
    expect((await persistedCopy.locator('.media-card__meta').textContent())?.trim()).toBe(copyMeta);

    // The stored blob still decodes in the editor after reload.
    await page.getByRole('button', { name: 'Edit Mono Bloom 240' }).click();
    await expect(page).toHaveURL(/#\/editor\?media=/);
    await expect(page.getByTestId('editor-save')).toBeEnabled();
    await expect(
      page.getByRole('img', { name: 'Mono Bloom 240 original preview' }),
    ).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('replaces an existing JPG only after explicit confirmation and persists the result', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await openApp(page, '#/library');

    const card = page.locator('[data-media-id="demo-dusk-ridge"]');
    const metaBefore = (await card.locator('.media-card__meta').textContent())?.trim() ?? '';
    expect(metaBefore).toBe('240×240 · 5.8 KB');

    await page.getByRole('button', { name: 'Edit Dusk Ridge' }).click();
    await expect(page).toHaveURL(/#\/editor\?media=demo-dusk-ridge/);
    const save = page.getByTestId('editor-save');
    await expect(save).toBeEnabled();
    await expect(page.getByTestId('stat-compression')).toHaveText('Original bytes kept');

    // Crop / rotate the JPG before re-encoding.
    const readout = page.locator('.control-readout');
    await page.getByRole('button', { name: 'Right 90°' }).click();
    await expect(readout).toHaveText('90°');
    const zoom = page.getByLabel('Zoom');
    await zoom.focus();
    await zoom.press('End');
    await expect(zoom).toHaveValue('300');

    // Maximum Storage preset lowers the JPEG quality.
    await page.getByTestId('preset-max-storage').click();
    await expect(page.getByTestId('preset-max-storage')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('stat-preset')).toHaveText('Maximum Storage');
    await expect(page.getByTestId('stat-processing')).toContainText(/attempt/);
    await expect(save).toBeEnabled();
    await expect(page.getByTestId('stat-compression')).not.toHaveText('Original bytes kept');

    // Replacement requires an explicit second confirmation.
    const replace = page.getByTestId('editor-replace');
    await replace.click();
    const confirmGroup = page.getByRole('group', { name: 'Confirm replace' });
    await expect(confirmGroup).toBeVisible();
    await expect(confirmGroup).toContainText('Overwrite “Dusk Ridge” in the library?');
    await confirmGroup.getByRole('button', { name: 'Keep copy only' }).click();
    await expect(confirmGroup).toBeHidden();
    await expect(replace).toBeVisible();

    await replace.click();
    await page.getByTestId('editor-confirm-replace').click();
    await expect(
      page.getByText(/Replaced “Dusk Ridge” with the optimised 240 × 240 JPG/),
    ).toBeVisible();

    // The editor remounts on the replaced item and its output is now compliant.
    await expect(readout).toHaveText('0°');
    await expect(page.getByTestId('stat-compression')).toHaveText('Original bytes kept');
    await expect(save).toBeEnabled();

    await page.locator('a[href="#/library"]:visible').first().click();
    await expect(page).toHaveURL(/#\/library/);
    await expect(mediaCards(page)).toHaveCount(5);
    const updated = page.locator('[data-media-name="Dusk Ridge"]');
    await expect(updated).toHaveCount(1);
    const metaAfter = (await updated.locator('.media-card__meta').textContent())?.trim() ?? '';
    expect(metaAfter).not.toBe(metaBefore);
    expect(metaAfter).toContain('240×240');

    await page.reload();
    await expect(page.locator('.conn-pill')).toBeVisible();
    await expect(mediaCards(page)).toHaveCount(5);
    expect(
      (await page.locator('[data-media-name="Dusk Ridge"] .media-card__meta').textContent())?.trim(),
    ).toBe(metaAfter);

    expect(errors).toEqual([]);
  });

  test('edits an animated GIF: preserves duration on FPS reduction, trims, saves a copy and shows it on the device', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await openApp(page, '#/library');
    await page.getByRole('button', { name: 'Edit Orbit Loop' }).click();
    await expect(page).toHaveURL(/#\/editor\?media=demo-orbit-loop/);

    const save = page.getByTestId('editor-save');
    await expect(save).toBeEnabled();

    // Both before/after panels hold the real GIF files and can replay together.
    await expect(page.getByRole('img', { name: 'Orbit Loop original preview' })).toBeVisible();
    await expect(
      page
        .getByTestId('editor-output-preview')
        .getByRole('img', { name: 'Orbit Loop optimized 240 × 240 output preview' }),
    ).toBeVisible();
    await expect(page.getByTestId('editor-replay')).toBeVisible();

    // A compliant GIF passes through untouched and reports its real timing.
    await expect(page.getByTestId('stat-frames')).toHaveText('16');
    await expect(page.getByTestId('stat-duration')).toHaveText('1.4 s');
    await expect(page.getByTestId('stat-fps')).toHaveText('11.1');
    await expect(page.getByTestId('stat-loop')).toHaveText('loops ∞');
    await expect(page.getByTestId('stat-trim')).toHaveText('Full clip');
    await expect(page.getByTestId('stat-compression')).toHaveText('Original bytes kept');
    await expect(page.getByTestId('stat-preset')).toHaveText('Balanced');

    // Reducing the frame rate preserves total duration.
    await page.getByTestId('gif-fps').selectOption('10');
    await expect(page.getByTestId('stat-frames')).toHaveText('14 (from 16)');
    await expect(page.getByTestId('stat-duration')).toHaveText('1.4 s');
    await expect(page.getByTestId('stat-fps')).toHaveText('9.7');
    await expect(page.getByTestId('stat-compression')).not.toHaveText('Original bytes kept');
    await expect(save).toBeEnabled();

    // Trimming shortens the clip and the readout reflects the cut window.
    await setRangeInput(page.getByTestId('gif-trim-end'), '700');
    await expect(page.getByTestId('editor-trim-readout')).toContainText(
      '0 ms – 700 ms of 1.4 s · trimmed',
    );
    await expect(page.getByTestId('stat-trim')).toContainText('Trimmed');
    await expect(page.getByTestId('stat-frames')).toHaveText('7 (from 16)');
    await expect(page.getByTestId('stat-duration')).toHaveText('700 ms');
    await expect(page.getByTestId('stat-fps')).toHaveText('10.0');
    await expect(save).toBeEnabled();

    // Restoring the full clip keeps the 10 FPS target.
    await page.getByTestId('gif-trim-reset').click();
    await expect(page.getByTestId('stat-trim')).toHaveText('Full clip');
    await expect(page.getByTestId('stat-duration')).toHaveText('1.4 s');
    await expect(page.getByTestId('stat-frames')).toHaveText('14 (from 16)');
    await expect(save).toBeEnabled();

    // Save the re-encoded GIF as a new copy.
    await expect(page.getByTestId('editor-copy-name')).toHaveValue('Orbit Loop 240');
    await save.click();
    await expect(
      page.getByText(/Saved a 240 × 240 GIF copy as “Orbit Loop 240”/),
    ).toBeVisible();

    await page.locator('a[href="#/library"]:visible').first().click();
    await expect(page).toHaveURL(/#\/library/);
    await expect(mediaCards(page)).toHaveCount(6);
    const original = page.locator('[data-media-name="Orbit Loop"]');
    await expect(original.locator('.media-card__meta')).toHaveText('240×240 · 1.4 s · 212 KB');
    const copy = page.locator('[data-media-name="Orbit Loop 240"]');
    await expect(copy).toHaveCount(1);
    await expect(copy.locator('.media-card__meta')).toContainText('240×240');
    await expect(copy.locator('.media-card__meta')).toContainText('1.4 s');

    // Send the saved copy to the virtual device and confirm it plays there.
    await page.getByRole('button', { name: 'Show Orbit Loop 240 on device' }).click();
    await page.locator('a[href="#/overview"]:visible').first().click();
    await expect(page).toHaveURL(/#\/overview/);
    await expect(page.locator('.now-card__title')).toHaveText('Orbit Loop 240');

    // Reload: the copy persists and still decodes as a real GIF.
    await page.reload();
    await expect(page.locator('.conn-pill')).toBeVisible();
    await expect(page.locator('.now-card__title')).toHaveText('Orbit Loop 240');
    await page.locator('a[href="#/library"]:visible').first().click();
    await expect(mediaCards(page)).toHaveCount(6);
    await page.getByRole('button', { name: 'Edit Orbit Loop 240' }).click();
    await expect(page.getByTestId('editor-save')).toBeEnabled();
    await expect(page.getByRole('img', { name: 'Orbit Loop 240 original preview' })).toBeVisible();
    await expect(page.getByTestId('stat-duration')).toHaveText('1.4 s');
    await expect(page.getByTestId('stat-fps')).toHaveText('9.7');
    await expect(page.getByTestId('stat-compression')).toHaveText('Original bytes kept');

    expect(errors).toEqual([]);
  });

  test('re-encodes a zoomed GIF with High Quality under 512 KB and reports honest compression', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await openApp(page, '#/library');
    await openUpload(page, [
      { name: 'emerald-doom-synthetic.gif', mimeType: 'image/gif', buffer: fixture('emerald-doom-synthetic.gif') },
    ]);
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByTestId('upload-output')).toContainText('GIF · 240 × 240 · 105 KB', {
      timeout: 20_000,
    });
    await expect(dialog.getByTestId('upload-add-button')).toBeEnabled();
    await dialog.getByTestId('upload-add-button').click();
    await expect(dialog).toBeHidden();
    await expect(mediaCards(page)).toHaveCount(6);

    await page.getByRole('button', { name: 'Edit emerald-doom-synthetic' }).click();
    const save = page.getByTestId('editor-save');
    await expect(save).toBeEnabled({ timeout: 20_000 });
    await expect(page.getByTestId('stat-compression')).toHaveText('Original bytes kept');

    // High Quality plus a 3× zoom forces a re-encode. With inter-frame delta
    // encoding the 48-frame output stays well under 512 KB, so no automatic
    // trade-offs are needed and the result is smaller than the 105 KB source.
    await page.getByTestId('preset-high').click();
    const zoom = page.getByLabel('Zoom');
    await zoom.focus();
    await zoom.press('End');
    await expect(zoom).toHaveValue('300');
    await expect(page.getByTestId('stat-preset')).toHaveText('High Quality');
    await expect(page.getByTestId('stat-compression')).toContainText('smaller', { timeout: 20_000 });
    await expect(page.getByTestId('editor-tradeoffs')).toHaveCount(0);
    await expect(page.getByTestId('editor-unreachable')).toHaveCount(0);
    await expect(page.getByTestId('stat-frames')).toHaveText('48');
    await expect(page.getByTestId('stat-duration')).toHaveText('3.0 s');
    await expect(page.getByTestId('stat-processing')).toContainText('1 attempt');
    const autoLabel = (await page.getByTestId('stat-output-size').innerText()).trim();
    const autoBytes = parseSizeLabel(autoLabel);
    expect(autoBytes).toBeLessThanOrEqual(512 * 1024);
    await expect(save).toBeEnabled();

    // Manual settings: disabling auto-tune and lowering the palette still fits.
    await page.locator('label.check', { hasText: 'Auto-tune to 512 KB' }).click();
    await expect(page.getByTestId('toggle-auto-tune')).not.toBeChecked();
    await page.getByTestId('gif-palette').selectOption('64');
    await expect(page.getByTestId('stat-effective')).toContainText('64 colours', { timeout: 20_000 });
    await expect(page.getByTestId('editor-unreachable')).toHaveCount(0);
    await expect(page.getByTestId('editor-tradeoffs')).toHaveCount(0);
    await expect(page.getByTestId('stat-frames')).toHaveText('48');
    await expect(page.getByTestId('stat-duration')).toHaveText('3.0 s');
    const manualBytes = parseSizeLabel(await page.getByTestId('stat-output-size').innerText());
    expect(manualBytes).toBeLessThanOrEqual(512 * 1024);
    await expect(save).toBeEnabled();

    expect(errors).toEqual([]);
  });

  test('applies pixel-art rendering mode and re-encodes when framing changes', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page, '#/library');
    await openUpload(page, [
      { name: 'photo-pixel-96.png', mimeType: 'image/png', buffer: fixture('photo-pixel-96.png') },
    ]);
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByTestId('upload-output')).toContainText('PNG · 240 × 240', {
      timeout: 20_000,
    });
    await expect(dialog.getByTestId('upload-add-button')).toBeEnabled();
    await dialog.getByTestId('upload-add-button').click();
    await expect(dialog).toBeHidden();
    await expect(mediaCards(page)).toHaveCount(6);

    await page.getByRole('button', { name: 'Edit photo-pixel-96' }).click();
    const save = page.getByTestId('editor-save');
    await expect(save).toBeEnabled({ timeout: 20_000 });
    await expect(page.getByTestId('stat-resample')).toHaveText('Smooth (photo)');
    const passLabel = (await page.getByTestId('stat-output-size').innerText()).trim();
    expect(passLabel).toBe('40.2 KB');
    await expect(page.getByTestId('stat-compression')).toHaveText('Original bytes kept');

    // At 1:1 the compliant 240×240 item is preserved even when Pixel art is selected.
    const rendering = page.getByRole('group', { name: 'Rendering mode' });
    await rendering.getByRole('button', { name: 'Pixel art' }).click();
    await expect(page.getByTestId('stat-resample')).toHaveText('Pixel art (nearest)');
    await expect(page.locator('.editor-canvas')).toHaveClass(/is-pixel/);
    await expect(page.getByTestId('stat-compression')).toHaveText('Original bytes kept');

    // Zooming forces a re-encode; nearest-neighbour keeps hard pixel blocks.
    const zoom = page.getByLabel('Zoom');
    await zoom.focus();
    await zoom.press('End');
    await expect(zoom).toHaveValue('300');
    await expect(page.getByTestId('stat-output-size')).not.toHaveText(passLabel);
    await expect(save).toBeEnabled();
    const nearestLabel = (await page.getByTestId('stat-output-size').innerText()).trim();
    const nearestBytes = parseSizeLabel(nearestLabel);
    await expect(page.getByTestId('stat-processing')).toContainText(/attempt/);
    await expect(page.getByTestId('stat-original-resolution')).toHaveText('240 × 240');
    await expect(page.getByTestId('stat-output-resolution')).toHaveText('240 × 240');

    // Smooth interpolation blurs the zoomed pixels and encodes to a larger file.
    await rendering.getByRole('button', { name: 'Smooth' }).click();
    await expect(page.getByTestId('stat-resample')).toHaveText('Smooth (photo)');
    await expect(page.getByTestId('stat-output-size')).not.toHaveText(nearestLabel);
    await expect(save).toBeEnabled();
    const smoothBytes = parseSizeLabel(await page.getByTestId('stat-output-size').innerText());
    expect(nearestBytes).toBeLessThan(smoothBytes);

    expect(errors).toEqual([]);
  });

  test('falls back gracefully when an editor link points at missing media', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page, '#/editor?media=missing-item');
    await expect(page.locator('.callout--subtle')).toContainText(
      'That media item is no longer in the library.',
    );
    await expect(page.locator('.callout--subtle')).toContainText('Orbit Loop');
    await expect(page.getByRole('img', { name: 'Orbit Loop original preview' })).toBeVisible();
    await expect(
      page.getByRole('img', { name: 'Orbit Loop optimized 240 × 240 output preview' }),
    ).toBeVisible();

    expect(errors).toEqual([]);
  });
});
