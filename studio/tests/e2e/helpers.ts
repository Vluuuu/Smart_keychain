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

/** Drive a range input through React's value tracker (range inputs ignore plain fill in some builds). */
export async function setRangeInput(locator: Locator, value: string): Promise<void> {
  await locator.evaluate((element, next) => {
    const input = element as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

/** Parse a "12.3 KB" / "1.20 MB" / "512 B" label into bytes for size comparisons. */
export function parseSizeLabel(label: string): number {
  const match = /([\d.]+)\s*(B|KB|MB)/.exec(label);
  if (!match) return Number.NaN;
  const value = Number(match[1]);
  const unit = match[2];
  if (unit === 'MB') return value * 1024 * 1024;
  if (unit === 'KB') return value * 1024;
  return value;
}
