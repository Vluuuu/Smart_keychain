import { expect, test } from '@playwright/test';
import { devicePanel, gotoSection, openApp, trackErrors } from './helpers';

test.describe('Device Settings', () => {
  test('updates display and playback settings, persists them and reflects them on the device', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page, '#/settings');

    const brightness = page.getByLabel('Brightness');
    await expect(brightness).toHaveValue('85');
    await brightness.focus();
    await brightness.press('Home');
    await expect(brightness).toHaveValue('20');
    await expect(brightness).toHaveAttribute('aria-valuetext', '20 percent');
    await expect(page.locator('.control-value').first()).toHaveText('20%');

    const sleep = page.getByRole('group', { name: 'Sleep timeout' });
    await expect(sleep.getByRole('button', { name: '1m', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await sleep.getByRole('button', { name: '15s', exact: true }).click();
    await expect(sleep.getByRole('button', { name: '15s', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const slideshow = page.getByRole('switch', { name: 'Automatic slideshow' });
    await expect(slideshow).toHaveAttribute('aria-checked', 'false');
    const interval = page.getByRole('group', { name: 'Slideshow interval' });
    await expect(interval.getByRole('button', { name: '3s', exact: true })).toBeDisabled();
    await slideshow.click();
    await expect(slideshow).toHaveAttribute('aria-checked', 'true');
    await expect(interval.getByRole('button', { name: '3s', exact: true })).toBeEnabled();
    await interval.getByRole('button', { name: '3s', exact: true }).click();
    await expect(interval.getByRole('button', { name: '3s', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Storage and connection facts stay clearly labelled as simulated/unverified.
    const storage = page.getByRole('region', { name: 'Simulated storage' });
    await expect(storage.getByRole('progressbar', { name: 'Simulated storage used' })).toHaveAttribute(
      'aria-valuenow',
      '16',
    );
    await expect(page.locator('.storage-stat__value').first()).toHaveText('5 / 24');
    await expect(page.getByText('192.168.4.1').first()).toBeVisible();
    await expect(page.getByText(/0\.1\.0-sim · not flashed/)).toBeVisible();
    await expect(page.getByText('Not connected').first()).toBeVisible();
    await expect(page.locator('.kv-row').filter({ hasText: 'Virtual AP name' })).toContainText(
      /VLUU-[0-9A-F]{4}/,
    );

    // Reload: settings come back from IndexedDB.
    await page.reload();
    await expect(page.locator('.conn-pill')).toBeVisible();
    await expect(page.getByLabel('Brightness')).toHaveValue('20');
    await expect(
      page.getByRole('group', { name: 'Sleep timeout' }).getByRole('button', { name: '15s', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('switch', { name: 'Automatic slideshow' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(
      page
        .getByRole('group', { name: 'Slideshow interval' })
        .getByRole('button', { name: '3s', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');

    // The virtual device reflects the persisted slideshow state.
    await gotoSection(page, 'overview');
    await expect(devicePanel(page).getByRole('button', { name: 'Pause slideshow' })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('resets simulator data after confirmation and restores demo defaults', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page, '#/settings');

    const brightness = page.getByLabel('Brightness');
    await brightness.focus();
    await brightness.press('Home');
    await expect(brightness).toHaveValue('20');

    const slideshow = page.getByRole('switch', { name: 'Automatic slideshow' });
    await slideshow.click();
    await expect(slideshow).toHaveAttribute('aria-checked', 'true');

    await page.locator('.settings-card--danger').getByRole('button', { name: 'Reset simulator' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Reset simulator data?' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Reset simulator', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/Simulator reset to the demo library and default settings/)).toBeVisible();

    await expect(page.getByLabel('Brightness')).toHaveValue('85');
    await expect(page.getByRole('switch', { name: 'Automatic slideshow' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await expect(
      page
        .getByRole('region', { name: 'Simulated storage' })
        .getByRole('progressbar', { name: 'Simulated storage used' }),
    ).toHaveAttribute('aria-valuenow', '16');
    await expect(page.locator('.storage-stat__value').first()).toHaveText('5 / 24');

    await page.reload();
    await expect(page.locator('.conn-pill')).toBeVisible();
    await expect(page.getByLabel('Brightness')).toHaveValue('85');

    expect(errors).toEqual([]);
  });
});
