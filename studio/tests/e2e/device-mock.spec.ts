import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { FACTORY_RESET_TOKEN } from '../../src/domain/constants';
import { MockVluuDeviceServer } from '../helpers/mockDeviceServer';
import { gotoSection, trackErrors } from './helpers';

const EMBEDDED_WWW_DIR = path.resolve(import.meta.dirname, '..', '..', '..', 'firmware', 'data', 'www');
const FIXTURES_DIR = path.resolve(import.meta.dirname, '..', 'fixtures');

test.describe('Embedded real-device HTTP transport (plain HTTP + gzip SPA)', () => {
  test.skip(
    !fs.existsSync(path.join(EMBEDDED_WWW_DIR, 'index.html.gz')),
    'Run tools/build_embedded_fs.mjs before embedded device E2E tests.',
  );

  test('serves gzipped Studio over plain HTTP, uploads via Web Worker, controls playback, and factory-resets', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    const mock = new MockVluuDeviceServer({
      deviceId: 'VLUU-E2E1',
      firmwareVersion: '0.3.0',
      staticDir: EMBEDDED_WWW_DIR,
    });
    const baseUrl = await mock.start();

    try {
      await page.goto(`${baseUrl}/#/overview`);
      await expect(page.locator('.conn-pill')).toContainText('VLUU-E2E1');
      await expect(page.getByText('Local AP session.').first()).toBeVisible();
      await expect(page.getByText('Not reported (battery sensor unverified in M3)')).toBeVisible();

      // Upload a GIF and photo over plain HTTP using the real Web Worker (.js.gz).
      const gifBuf = fs.readFileSync(path.join(FIXTURES_DIR, 'delta-transparency-240.gif'));
      const jpgBuf = fs.readFileSync(path.join(FIXTURES_DIR, 'photo-small-240.jpg'));

      await page.locator('button[aria-label="Add media"]:visible').first().click();
      await page.locator('[data-testid="file-input"]').setInputFiles([
        { name: 'delta-transparency-240.gif', mimeType: 'image/gif', buffer: gifBuf },
        { name: 'photo-small-240.jpg', mimeType: 'image/jpeg', buffer: jpgBuf },
      ]);

      const dialog = page.getByRole('dialog');
      await expect(dialog.locator('[data-testid="upload-output"]')).toHaveCount(2, { timeout: 15_000 });
      const addBtn = dialog.getByTestId('upload-add-button');
      await expect(addBtn).toBeEnabled();
      await addBtn.click();
      await expect(dialog).toBeHidden({ timeout: 15_000 });

      expect(mock.storedItems).toHaveLength(2);
      await expect(page.locator('.stat-card__value').first()).toHaveText('2');

      // Settings page shows real capabilities + factory reset with explicit confirmation.
      await gotoSection(page, 'settings');
      await expect(page.getByText('Unverified (gated until M4)')).toBeVisible();
      await expect(page.getByText('Not reported (unverified)')).toBeVisible();

      await page.locator('.settings-card--danger').getByRole('button', { name: 'Factory reset device' }).click();
      const resetDialog = page.getByRole('dialog');
      await expect(resetDialog.getByRole('heading', { name: 'Factory reset VLUU device?' })).toBeVisible();
      await resetDialog.getByLabel('Factory reset confirmation token').fill(FACTORY_RESET_TOKEN);
      await resetDialog.getByRole('button', { name: 'Factory reset', exact: true }).click();
      await expect(resetDialog).toBeHidden();
      expect(mock.storedItems).toHaveLength(0);

      expect(errors).toEqual([]);
    } finally {
      await mock.stop();
    }
  });

  test('shows honest disconnected state and mobile AP instructions when device is unreachable', async ({
    page,
  }) => {
    const mock = new MockVluuDeviceServer({
      deviceId: 'VLUU-OFF1',
      firmwareVersion: '0.3.0',
      staticDir: EMBEDDED_WWW_DIR,
    });
    const baseUrl = await mock.start();

    try {
      // Load the page cleanly once, then stop the server before reloading /api/v1/state via query override.
      await page.goto(`${baseUrl}/#/overview`);
      await expect(page.locator('.conn-pill')).toContainText('VLUU-OFF1');
    } finally {
      await mock.stop();
    }

    // Open dev Studio pointed explicitly at the stopped mock port.
    await page.goto(`/?transport=device&deviceUrl=${encodeURIComponent(baseUrl)}#/overview`);
    await expect(page.getByRole('heading', { name: 'Could not reach VLUU device' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText(/Hold Button 2 on VLUU/)).toBeVisible();
    await expect(page.getByText(/http:\/\/192\.168\.4\.1/)).toBeVisible();
  });
});
