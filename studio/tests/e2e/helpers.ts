import { expect, type Locator, type Page } from '@playwright/test';

export type Section = 'overview' | 'library' | 'editor' | 'settings';

export const SEEDED_NAMES = ['Orbit Loop', 'Dusk Ridge', 'Mono Bloom', 'Signal Waves', 'Paper Cat'];

/** Collect browser console errors and uncaught page errors for a test. */
export function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  return errors;
}

/** Open the app on a route and wait until the simulator has booted. */
export async function openApp(page: Page, hash = '#/overview'): Promise<void> {
  await page.goto(`/${hash}`);
  await expect(page.locator('.conn-pill')).toBeVisible();
  await expect(page.locator('.app')).toBeVisible();
}

/** Click the visible primary navigation entry (sidebar on desktop, bottom nav on mobile). */
export async function gotoSection(page: Page, section: Section): Promise<void> {
  await page.locator(`a[href="#/${section}"]:visible`).first().click();
  await expect(page).toHaveURL(new RegExp(`#/${section}`));
}

export function mediaCards(page: Page): Locator {
  return page.getByTestId('media-card');
}

export async function cardNames(page: Page): Promise<string[]> {
  return mediaCards(page).evaluateAll((cards) =>
    cards.map((card) => card.getAttribute('data-media-name') ?? ''),
  );
}

/** The single visible device panel on the current route. */
export function devicePanel(page: Page): Locator {
  return page.locator('.device-panel:visible').first();
}

/** Open the upload dialog through the top bar button and stage the given files. */
export async function openUpload(
  page: Page,
  files: { name: string; mimeType: string; buffer: Buffer }[],
): Promise<Locator> {
  // "Add media" opens the native picker; the review dialog appears once files
  // are chosen, so drive the hidden input directly instead of the OS dialog.
  await page.locator('button[aria-label="Add media"]:visible').first().click();
  await page.locator('[data-testid="file-input"]').setInputFiles(files);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Add media' })).toBeVisible();
  await expect(dialog.locator('[data-testid="upload-row"]')).toHaveCount(files.length);
  return dialog;
}
