import { expect, test } from '@playwright/test';
import { devicePanel, gotoSection, openApp, trackErrors } from './helpers';

test.describe('Virtual device behaviour', () => {
  test('steps through media with keys and keyboard, and toggles the slideshow', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page);

    const panel = devicePanel(page);
    const nowName = panel.locator('.now-playing__name');
    await expect(nowName).toHaveText('Orbit Loop');

    await panel.getByRole('button', { name: 'Next media', exact: true }).click();
    await expect(nowName).toHaveText('Dusk Ridge');
    await expect(panel.locator('.now-playing__count')).toHaveText('2 / 5');

    await panel.getByRole('button', { name: 'Previous media', exact: true }).click();
    await expect(nowName).toHaveText('Orbit Loop');

    // Previous wraps to the last item; keyboard arrows mirror the device keys.
    await panel.getByRole('button', { name: 'Previous media', exact: true }).click();
    await expect(nowName).toHaveText('Paper Cat');
    await expect(panel.locator('.now-playing__count')).toHaveText('5 / 5');

    await page.keyboard.press('ArrowRight');
    await expect(nowName).toHaveText('Orbit Loop');
    await page.keyboard.press('ArrowLeft');
    await expect(nowName).toHaveText('Paper Cat');

    // Slideshow from the transport control.
    await panel.getByRole('button', { name: 'Play slideshow' }).click();
    await expect(panel.getByRole('button', { name: 'Pause slideshow' })).toBeVisible();
    await expect(nowName).not.toHaveText('Paper Cat', { timeout: 8_000 });

    // Space toggles the slideshow when focus is not on a control.
    await page.getByRole('heading', { level: 1 }).click();
    await page.keyboard.press('Space');
    await expect(panel.getByRole('button', { name: 'Play slideshow' })).toBeVisible();
    await page.keyboard.press('Space');
    await expect(panel.getByRole('button', { name: 'Pause slideshow' })).toBeVisible();
    await panel.getByRole('button', { name: 'Pause slideshow' }).click();
    await expect(panel.getByRole('button', { name: 'Play slideshow' })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('sleeps after the configured idle timeout and wakes without navigating', async ({ page }) => {
    test.setTimeout(60_000);
    const errors = trackErrors(page);
    await openApp(page, '#/settings');

    const sleep = page.getByRole('group', { name: 'Sleep timeout' });
    await sleep.getByRole('button', { name: '15s', exact: true }).click();
    await expect(sleep.getByRole('button', { name: '15s', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await gotoSection(page, 'overview');
    const panel = devicePanel(page);
    const mockup = panel.getByTestId('device-mockup');
    const nowName = panel.locator('.now-playing__name');
    await expect(nowName).toHaveText('Orbit Loop');
    await expect(mockup).toHaveAttribute('data-asleep', 'false');

    // Idle for the 15-second timeout: the simulated screen goes dark.
    await expect(panel.getByRole('button', { name: 'Wake virtual device' })).toBeVisible({
      timeout: 22_000,
    });
    await expect(mockup).toHaveAttribute('data-asleep', 'true');
    await expect(panel).toContainText('Screen asleep. Tap the display or press a key to wake.');

    // Waking does not navigate away from the current item.
    await panel.getByRole('button', { name: 'Wake virtual device' }).click();
    await expect(mockup).toHaveAttribute('data-asleep', 'false');
    await expect(nowName).toHaveText('Orbit Loop');

    // Normal navigation resumes after waking.
    await page.keyboard.press('ArrowRight');
    await expect(nowName).toHaveText('Dusk Ridge');

    expect(errors).toEqual([]);
  });

  test('opens the device drawer on narrow viewports', async ({ page }) => {
    const errors = trackErrors(page);
    await openApp(page);
    await page.setViewportSize({ width: 900, height: 900 });

    const openButton = page.getByRole('button', { name: 'Open virtual device' });
    await expect(openButton).toBeVisible();
    await openButton.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Live preview' })).toBeVisible();
    await expect(dialog.locator('.now-playing__name')).toHaveText('Orbit Loop');
    await dialog.getByRole('button', { name: 'Next media', exact: true }).click();
    await expect(dialog.locator('.now-playing__name')).toHaveText('Dusk Ridge');

    await dialog.getByRole('button', { name: 'Close device preview' }).click();
    await expect(dialog).toBeHidden();

    expect(errors).toEqual([]);
  });
});
