import { expect, test } from '@playwright/test';
import { openApp, trackErrors } from './helpers';

test.describe('Media Editor', () => {
  test('rotates, reframes and saves a 240 × 240 raster copy that survives reload', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page, '#/library');

    const card = page.locator('[data-media-id="demo-mono-bloom"]');
    const metaBefore = (await card.locator('.media-card__meta').textContent())?.trim() ?? '';
    await page.getByRole('button', { name: 'Edit Mono Bloom' }).click();
    await expect(page).toHaveURL(/#\/editor\?media=demo-mono-bloom/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Frame it for 240 × 240.');

    const canvas = page.locator('.editor-canvas');
    await expect(canvas).toBeVisible();
    const save = page.getByTestId('editor-save');
    await expect(save).toBeEnabled();
    await expect(save).toHaveText(/Save 240 × 240 copy/);

    const readout = page.locator('.control-readout');
    await expect(readout).toHaveText('0°');
    await page.getByRole('button', { name: 'Right 90°' }).click();
    await expect(readout).toHaveText('90°');
    await expect(canvas).toBeVisible();

    const framing = page.getByRole('group', { name: 'Framing mode' });
    await framing.getByRole('button', { name: 'Fit inside' }).click();
    await expect(framing.getByRole('button', { name: 'Fit inside' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(readout).toHaveText('0°');
    await expect(framing.getByRole('button', { name: 'Fill square' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Zoom via keyboard on the range input, then rotate before saving.
    const zoom = page.getByLabel('Zoom');
    await zoom.focus();
    await zoom.press('End');
    await expect(page.locator('.control-value').last()).toHaveText('300%');
    await page.getByRole('button', { name: 'Left 90°' }).click();
    await expect(readout).toHaveText('270°');

    await save.click();
    await expect(page.getByText(/Saved a 240 × 240 PNG copy of “Mono Bloom”/)).toBeVisible();
    // The editor remounts on the replaced item, so the transform is back to default.
    await expect(readout).toHaveText('0°');
    await expect(save).toBeEnabled();

    // The replaced copy is a 240 × 240 PNG persisted in the simulator library.
    await page.locator('a[href="#/library"]:visible').first().click();
    await expect(page).toHaveURL(/#\/library/);
    const updatedCard = page.locator('[data-media-id="demo-mono-bloom"]');
    await expect(updatedCard).toHaveCount(1);
    await expect(updatedCard).toHaveAttribute('data-media-name', 'Mono Bloom');
    const metaAfter = (await updatedCard.locator('.media-card__meta').textContent())?.trim() ?? '';
    expect(metaAfter).toContain('240×240');
    expect(metaAfter).toMatch(/KB$/);

    await page.reload();
    await expect(page.locator('.conn-pill')).toBeVisible();
    const persistedCard = page.locator('[data-media-id="demo-mono-bloom"]');
    await expect(persistedCard).toHaveCount(1);
    expect((await persistedCard.locator('.media-card__meta').textContent())?.trim()).toBe(metaAfter);

    // The stored blob still decodes in the editor after reload.
    await page.getByRole('button', { name: 'Edit Mono Bloom' }).click();
    await expect(page).toHaveURL(/#\/editor\?media=demo-mono-bloom/);
    await expect(page.getByTestId('editor-save')).toBeEnabled();
    // The saved copy is a different byte size from the original demo asset.
    expect(metaAfter).not.toBe(metaBefore);

    expect(errors).toEqual([]);
  });

  test('shows GIF metadata read-only and allows selecting it for the device', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page, '#/library');
    await page.getByRole('button', { name: 'Edit Orbit Loop' }).click();
    await expect(page).toHaveURL(/#\/editor\?media=demo-orbit-loop/);

    await expect(page.getByRole('img', { name: 'Orbit Loop animated GIF preview' })).toBeVisible();
    const details = page.getByRole('region', { name: 'GIF details' });
    const specRow = (label: string) => details.locator('.spec-row').filter({ hasText: label });
    await expect(specRow('Frames').locator('dd')).toHaveText('16');
    await expect(specRow('Loop duration').locator('dd')).toHaveText('1.4 s');
    await expect(specRow('Loop count').locator('dd')).toHaveText('loops ∞');
    await expect(specRow('Stored size').locator('dd')).toHaveText('212 KB');
    await expect(details).toContainText('Animated GIFs are read-only in M1.');
    await expect(page.getByTestId('editor-save')).toHaveCount(0);
    // Orbit Loop is already the active item.
    await expect(page.getByRole('button', { name: 'Showing on device' })).toBeDisabled();

    // Switch to another GIF from the strip and send it to the device.
    await page.getByRole('button', { name: 'Edit Signal Waves' }).click();
    await expect(page).toHaveURL(/#\/editor\?media=demo-signal-waves/);
    await expect(page.getByRole('img', { name: 'Signal Waves animated GIF preview' })).toBeVisible();
    await expect(specRow('Frames').locator('dd')).toHaveText('16');
    const showButton = page.getByRole('button', { name: 'Show on device' });
    await expect(showButton).toBeEnabled();
    await showButton.click();
    await expect(page.getByRole('button', { name: 'Showing on device' })).toBeDisabled();

    await page.locator('a[href="#/overview"]:visible').first().click();
    await expect(page.locator('.now-card__title')).toHaveText('Signal Waves');

    expect(errors).toEqual([]);
  });

  test('falls back gracefully when an editor link points at missing media', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page, '#/editor?media=missing-item');
    await expect(page.locator('.callout--subtle')).toContainText(
      'That media item is no longer in the library.',
    );
    await expect(page.locator('.callout--subtle')).toContainText('Orbit Loop');
    await expect(page.getByRole('img', { name: 'Orbit Loop animated GIF preview' })).toBeVisible();

    expect(errors).toEqual([]);
  });
});
