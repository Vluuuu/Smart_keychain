import { expect, test } from '@playwright/test';
import {
  SEEDED_NAMES,
  cardNames,
  devicePanel,
  gotoSection,
  mediaCards,
  openApp,
  trackErrors,
} from './helpers';

test.describe('Media Library', () => {
  test('lists seeded media, then filters, searches, sorts and selects for the device', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page, '#/library');
    await expect(mediaCards(page)).toHaveCount(5);
    expect(await cardNames(page)).toEqual(SEEDED_NAMES);

    // Format filter
    await page.locator('.filter-chip').filter({ hasText: 'GIF' }).click();
    await expect(mediaCards(page)).toHaveCount(2);
    expect(await cardNames(page)).toEqual(['Orbit Loop', 'Signal Waves']);
    await expect(page.locator('.library-toolbar__count')).toHaveText('2 of 5 items');
    await page.locator('.filter-chip').filter({ hasText: 'All' }).click();
    await expect(mediaCards(page)).toHaveCount(5);

    // Search + empty state
    const search = page.getByRole('searchbox', { name: 'Search media' });
    await search.fill('dusk');
    await expect(mediaCards(page)).toHaveCount(1);
    expect(await cardNames(page)).toEqual(['Dusk Ridge']);
    await search.fill('zzzz');
    await expect(mediaCards(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'No media matches' })).toBeVisible();
    await page.getByRole('button', { name: 'Clear search and filters' }).click();
    await expect(mediaCards(page)).toHaveCount(5);

    // Sorting
    await page.getByLabel('Sort media').selectOption('name');
    await expect.poll(() => cardNames(page)).toEqual([
      'Dusk Ridge',
      'Mono Bloom',
      'Orbit Loop',
      'Paper Cat',
      'Signal Waves',
    ]);
    await page.getByLabel('Sort media').selectOption('size');
    await expect.poll(async () => (await cardNames(page))[0]).toBe('Orbit Loop');
    await page.getByLabel('Sort media').selectOption('custom');
    expect(await cardNames(page)).toEqual(SEEDED_NAMES);

    // Select for the virtual device
    await page.getByRole('button', { name: 'Show Signal Waves on device' }).click();
    await expect(page.getByRole('button', { name: 'Show Signal Waves on device' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Show Orbit Loop on device' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(
      page.locator('[data-media-id="demo-signal-waves"] .badge--active'),
    ).toHaveText(/On device/);

    await gotoSection(page, 'overview');
    await expect(page.locator('.now-card__title')).toHaveText('Signal Waves');
    await expect(devicePanel(page).locator('.now-playing__name')).toHaveText('Signal Waves');

    expect(errors).toEqual([]);
  });

  test('renames, reorders and deletes media and persists everything after reload', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page, '#/library');
    await expect(mediaCards(page)).toHaveCount(5);

    // Rename
    await page.getByRole('button', { name: 'Rename Dusk Ridge' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Rename media' })).toBeVisible();
    const nameInput = dialog.getByLabel('Display name');
    await expect(nameInput).toHaveValue('Dusk Ridge');
    await nameInput.fill('Golden Hour');
    await dialog.getByRole('button', { name: 'Save name' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('[data-media-name="Golden Hour"]')).toHaveCount(1);
    await expect(page.getByText(/Renamed to “Golden Hour”/)).toBeVisible();

    // Empty names cannot be submitted
    await page.getByRole('button', { name: 'Rename Mono Bloom' }).click();
    await expect(dialog.getByRole('heading', { name: 'Rename media' })).toBeVisible();
    await dialog.getByLabel('Display name').fill('   ');
    await expect(dialog.getByRole('button', { name: 'Save name' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    // Reorder with the accessible arrows
    await page.getByRole('button', { name: 'Move Mono Bloom earlier' }).click();
    await expect.poll(() => cardNames(page)).toEqual([
      'Orbit Loop',
      'Mono Bloom',
      'Golden Hour',
      'Signal Waves',
      'Paper Cat',
    ]);

    // Delete
    await page.getByRole('button', { name: 'Delete Paper Cat' }).click();
    await expect(dialog.getByRole('heading', { name: 'Delete “Paper Cat”?' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Delete media' }).click();
    await expect(dialog).toBeHidden();
    await expect(mediaCards(page)).toHaveCount(4);
    await expect(page.locator('[data-media-name="Paper Cat"]')).toHaveCount(0);
    await expect(page.getByText(/Deleted “Paper Cat” from the simulator library/)).toBeVisible();

    // Everything survives a reload (IndexedDB persistence)
    await page.reload();
    await expect(page.locator('.conn-pill')).toBeVisible();
    await expect(mediaCards(page)).toHaveCount(4);
    expect(await cardNames(page)).toEqual([
      'Orbit Loop',
      'Mono Bloom',
      'Golden Hour',
      'Signal Waves',
    ]);
    await expect(page.locator('[data-media-name="Golden Hour"]')).toHaveCount(1);

    expect(errors).toEqual([]);
  });
});
