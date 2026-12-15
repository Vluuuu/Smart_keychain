import { expect, test } from '@playwright/test';
import { devicePanel, gotoSection, openApp, trackErrors } from './helpers';

test.describe('Overview', () => {
  test('boots into the simulated device with demo media and no console errors', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your VLUU, at a glance.');
    await expect(page.locator('.conn-pill')).toContainText('Simulator');
    await expect(page.getByText('Simulator mode.').first()).toBeVisible();
    await expect(page.getByText('Hardware not connected').first()).toBeVisible();

    const panel = devicePanel(page);
    await expect(panel).toBeVisible();
    await expect(panel.locator('.now-playing__name')).toHaveText('Orbit Loop');
    await expect(panel.getByTestId('device-mockup')).toHaveAttribute('data-asleep', 'false');
    await expect(
      panel.getByRole('img', { name: 'Orbit Loop on the virtual 240 by 240 display' }),
    ).toBeVisible();
    await expect(panel.locator('.now-playing__count')).toHaveText('1 / 5');

    await expect(page.locator('.stat-card__value').first()).toHaveText('5');
    await expect(page.getByText('JPG 1 · PNG 2 · GIF 2')).toBeVisible();
    await expect(page.locator('.now-card__title')).toHaveText('Orbit Loop');
    await expect(page.locator('.callout__chip')).toHaveText('Hardware not connected');

    expect(errors).toEqual([]);
  });

  test('navigates between all four sections and updates the document title', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page);
    await expect(page).toHaveTitle('Overview · VLUU Studio');

    await gotoSection(page, 'library');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Everything on your keychain.');
    await expect(page).toHaveTitle('Media Library · VLUU Studio');

    await gotoSection(page, 'editor');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Frame it for 240 × 240.');
    await expect(page).toHaveTitle('Media Editor · VLUU Studio');

    await gotoSection(page, 'settings');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tune the display and playback.');
    await expect(page).toHaveTitle('Device Settings · VLUU Studio');

    await gotoSection(page, 'overview');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your VLUU, at a glance.');

    expect(errors).toEqual([]);
  });
});
