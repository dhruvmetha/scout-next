import { expect, test, type Locator, type Page } from '@playwright/test';

const word = (page: Page, text: string) => page.locator('.textLayer').getByText(text, { exact: true });

async function select(locator: Locator) {
  return locator.evaluate((span) => {
    const range = document.createRange();
    range.selectNodeContents(span);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return selection?.toString();
  });
}

async function zoomTo(page: Page, scale: number) {
  await page.getByRole('button', { name: `${String(scale * 100)}%`, exact: true }).click();
  await expect.poll(async () => (await box(page.locator('.textLayer'))).width).toBe(400 * scale);
}

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('Expected a visible box');
  return bounds;
}

async function drag(locator: Locator, pointerType: 'pen' | 'touch') {
  await locator.evaluate((span, type) => {
    const { x, y, width, height } = span.getBoundingClientRect();
    for (const [event, offset] of [['pointerdown', 0.2], ['pointermove', 0.5], ['pointerup', 0.8]] as const) {
      span.dispatchEvent(new PointerEvent(event, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: type,
        clientX: x + width * offset,
        clientY: y + height * (0.25 + offset / 2),
        buttons: event === 'pointerup' ? 0 : 1,
        pressure: event === 'pointerup' ? 0 : 0.5,
      }));
    }
  }, pointerType);
}

test.beforeEach(async ({ page }) => {
  await page.goto('spikes/reader/');
  await expect(word(page, 'alpha')).toBeVisible();
});

test('a highlight stays on its words after zoom', async ({ page }) => {
  const bravo = word(page, 'bravo');
  expect(await select(bravo)).toBe('bravo');
  await page.getByRole('button', { name: 'Highlight' }).click();
  for (const scale of [1, 2, 3]) {
    await zoomTo(page, scale);
    const text = await box(bravo);
    const mark = await box(page.locator('[data-highlight]'));
    for (const edge of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(mark[edge] - text[edge]), `${edge} at ${String(scale * 100)}%`).toBeLessThanOrEqual(1);
    }
  }
});

test('a pen stroke stays on its word after zoom', async ({ page }) => {
  const charlie = word(page, 'charlie');
  await drag(charlie, 'pen');
  const points = await page.evaluate(() => window.reader?.strokes[0]?.points);
  expect(points).toHaveLength(3);
  for (const scale of [1, 2, 3]) {
    await zoomTo(page, scale);
    const text = await box(charlie);
    const ink = await box(page.locator('[data-stroke]'));
    const centerX = ink.x + ink.width / 2;
    const centerY = ink.y + ink.height / 2;
    expect(centerX).toBeGreaterThan(text.x);
    expect(centerX).toBeLessThan(text.x + text.width);
    expect(centerY).toBeGreaterThan(text.y);
    expect(centerY).toBeLessThan(text.y + text.height);
    expect(await page.evaluate(() => window.reader?.strokes[0]?.points)).toEqual(points);
  }
});

test('text stays selectable after zoom', async ({ page }) => {
  await zoomTo(page, 2);
  expect(await select(word(page, 'alpha'))).toBe('alpha');
});

test('a touch drag does not draw', async ({ page }) => {
  await page.getByRole('button', { name: 'Ink' }).click();
  await drag(word(page, 'bravo'), 'touch');
  expect(await page.evaluate(() => window.reader?.strokes)).toHaveLength(0);
});
