import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mediaCards, openApp, openUpload, trackErrors } from './helpers';

const here = path.dirname(fileURLToPath(import.meta.url));
const demoDir = path.resolve(here, '../../public/demo');
const pngBuffer = fs.readFileSync(path.join(demoDir, 'mono-bloom.png'));
const gifBuffer = fs.readFileSync(path.join(demoDir, 'orbit-loop.gif'));

test.describe('Upload flow', () => {
  test('previews, validates and adds files only after confirmation, then persists them', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page, '#/library');
    await expect(mediaCards(page)).toHaveCount(5);

    const dialog = await openUpload(page, [
      { name: 'sun-copy.png', mimeType: 'image/png', buffer: pngBuffer },
      { name: 'loop-copy.gif', mimeType: 'image/gif', buffer: gifBuffer },
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Just some notes.') },
      { name: 'broken.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a', 'ascii') },
    ]);

    const rows = dialog.getByTestId('upload-row');
    await expect(rows).toHaveCount(4);

    // Valid rows expose editable names, decoded metadata and a preview image.
    const pngInput = dialog.getByLabel('Name for sun-copy.png');
    const gifInput = dialog.getByLabel('Name for loop-copy.gif');
    await expect(pngInput).toHaveValue('sun-copy');
    await expect(gifInput).toHaveValue('loop-copy');
    await expect(dialog.getByRole('img', { name: 'Preview of sun-copy' })).toBeVisible();
    await expect(dialog.getByRole('img', { name: 'Preview of loop-copy' })).toBeVisible();
    await expect(rows.nth(0)).toContainText('PNG · 240 × 240 · 32.1 KB');
    await expect(rows.nth(1)).toContainText('GIF · 240 × 240 · 16 frames · 1.4 s · loops ∞ · 212 KB');

    // Invalid rows explain why they are blocked.
    await expect(rows.nth(2)).toContainText('Unsupported file. Choose a JPG, PNG or animated GIF.');
    await expect(rows.nth(2)).toContainText('Blocked');
    await expect(rows.nth(3)).toContainText(/GIF could not be read/);
    await expect(rows.nth(3)).toContainText('Blocked');
    await expect(dialog.locator('.chip--danger')).toHaveCount(2);

    const summary = dialog.locator('.upload__summary');
    await expect(summary).toContainText('2 of 2 valid files ready to add · 2 blocked');

    const addButton = dialog.getByTestId('upload-add-button');
    await expect(addButton).toBeEnabled();
    await expect(addButton).toContainText(/Add 2 items · /);

    // Rename before upload.
    await pngInput.fill('Sun Copy');
    await expect(dialog.getByRole('img', { name: 'Preview of Sun Copy' })).toBeVisible();

    // Unchecking a valid row removes it from the pending total. The native
    // checkbox is visually hidden for styling, so click its label like a user.
    const gifCheckbox = dialog.getByRole('checkbox', { name: 'Include loop-copy' });
    await expect(gifCheckbox).toBeChecked();
    await rows.nth(1).locator('.check').click();
    await expect(gifCheckbox).not.toBeChecked();
    await expect(addButton).toContainText(/Add 1 item · /);
    await expect(summary).toContainText('1 of 2 valid files ready to add · 2 blocked');
    await rows.nth(1).locator('.check').click();
    await expect(gifCheckbox).toBeChecked();
    await expect(addButton).toContainText(/Add 2 items · /);

    // Nothing is saved before the confirm button is pressed.
    await expect(mediaCards(page)).toHaveCount(5);

    await addButton.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/2 items added to the simulator library/)).toBeVisible();
    await expect(mediaCards(page)).toHaveCount(7);
    await expect(page.locator('[data-media-name="Sun Copy"]')).toHaveCount(1);
    await expect(page.locator('[data-media-name="loop-copy"]')).toHaveCount(1);

    // Added media and blobs survive a reload.
    await page.reload();
    await expect(page.locator('.conn-pill')).toBeVisible();
    await expect(mediaCards(page)).toHaveCount(7);
    await expect(page.locator('[data-media-name="Sun Copy"]')).toHaveCount(1);
    await expect(page.locator('[data-media-name="loop-copy"]')).toHaveCount(1);

    expect(errors).toEqual([]);
  });

  test('blocks invalid-only selections and cancels without saving', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page, '#/library');
    await expect(mediaCards(page)).toHaveCount(5);

    const invalidDialog = await openUpload(page, [
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Nothing to see here.') },
    ]);
    await expect(invalidDialog.getByTestId('upload-row')).toContainText(
      'Unsupported file. Choose a JPG, PNG or animated GIF.',
    );
    await expect(invalidDialog.locator('.upload__summary')).toContainText(
      'No valid files are ready to add · 1 blocked',
    );
    await expect(invalidDialog.getByTestId('upload-add-button')).toBeDisabled();
    await expect(invalidDialog.getByTestId('upload-add-button')).toHaveText('Nothing to add');
    await invalidDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(invalidDialog).toBeHidden();
    await expect(mediaCards(page)).toHaveCount(5);

    const cancelledDialog = await openUpload(page, [
      { name: 'sun-copy.png', mimeType: 'image/png', buffer: pngBuffer },
    ]);
    await expect(cancelledDialog.getByTestId('upload-add-button')).toBeEnabled();
    await cancelledDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(cancelledDialog).toBeHidden();
    await expect(mediaCards(page)).toHaveCount(5);

    expect(errors).toEqual([]);
  });
});
