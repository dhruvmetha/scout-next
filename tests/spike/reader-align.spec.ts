import { expect, test, type Locator, type Page } from '@playwright/test';

const word = (page: Page, text: string) => page.locator('.textLayer').getByText(text, { exact: true });

async function zoomTo(page: Page, scale: number) {
  await page.getByRole('button', { name: `${String(scale * 100)}%`, exact: true }).click();
  await expect.poll(async () => (await box(page.locator('.textLayer'))).width).toBe(400 * scale);
  await expect.poll(() => page.locator('main img').evaluate(
    (image) => image instanceof HTMLImageElement ? image.naturalWidth / devicePixelRatio : 0,
  ), { timeout: 15_000 }).toBe(400 * scale);
}

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('Expected a visible box');
  return bounds;
}

async function printedWord(page: Page, x: number, y: number, scale: number) {
  return page.getByRole('main', { name: 'PDF' }).evaluate((host, { x, y, scale }) => {
    const image = host.querySelector('img');
    if (!image) throw new Error('Expected the PDF image');
    const bounds = image.getBoundingClientRect();
    const left = x * scale;
    const top = (500 - y - 18) * scale;
    const width = 60 * scale;
    const height = 20 * scale;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Expected a pixel sampling context');
    const dx = image.naturalWidth / bounds.width;
    const dy = image.naturalHeight / bounds.height;
    context.drawImage(image, left * dx, top * dy, width * dx, height * dy, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    canvas.width = canvas.height = 0;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let offset = 0; offset < data.length; offset += 4) {
      if ((data[offset] ?? 255) >= 128 || !data[offset + 3]) continue;
      const column = (offset / 4) % width;
      const row = Math.floor(offset / 4 / width);
      minX = Math.min(minX, column);
      minY = Math.min(minY, row);
      maxX = Math.max(maxX, column);
      maxY = Math.max(maxY, row);
    }
    if (maxX < 0) throw new Error('Expected printed text at the fixture position');
    return {
      left: bounds.left + left + minX,
      top: bounds.top + top + minY,
      right: bounds.left + left + maxX + 1,
      bottom: bounds.top + top + maxY + 1,
    };
  }, { x, y, scale });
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
  expect(await bravo.evaluate((span) => {
    const range = document.createRange();
    range.selectNodeContents(span);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return selection?.toString();
  })).toBe('bravo');
  await page.getByRole('button', { name: 'Highlight' }).click();
  for (const scale of [1, 2, 3]) {
    await zoomTo(page, scale);
    const text = await box(bravo);
    const mark = await box(page.locator('[data-highlight]'));
    const printed = await printedWord(page, 36, 420, scale);
    for (const edge of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(mark[edge] - text[edge]), `${edge} at ${String(scale * 100)}%`).toBeLessThanOrEqual(1);
    }
    expect(mark.x).toBeLessThanOrEqual(printed.left + 1);
    expect(mark.y).toBeLessThanOrEqual(printed.top + 1);
    expect(mark.x + mark.width).toBeGreaterThanOrEqual(printed.right - 1);
    expect(mark.y + mark.height).toBeGreaterThanOrEqual(printed.bottom - 1);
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
    const printed = await printedWord(page, 220, 450, scale);
    const ink = await box(page.locator('[data-stroke]'));
    const centerX = ink.x + ink.width / 2;
    const centerY = ink.y + ink.height / 2;
    expect(centerX).toBeGreaterThan(Math.max(text.x, printed.left));
    expect(centerX).toBeLessThan(Math.min(text.x + text.width, printed.right));
    expect(centerY).toBeGreaterThan(Math.max(text.y, printed.top));
    expect(centerY).toBeLessThan(Math.min(text.y + text.height, printed.bottom));
    expect(await page.evaluate(() => window.reader?.strokes[0]?.points)).toEqual(points);
  }
});

test('text stays selectable after zoom', async ({ page }) => {
  await zoomTo(page, 2);
  const { x, y, width, height } = await box(word(page, 'alpha'));
  await page.mouse.move(x + 1, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width - 1, y + height / 2, { steps: 5 });
  await page.mouse.up();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('alpha');
});

test('a touch drag does not draw', async ({ page }) => {
  await page.getByRole('button', { name: 'Ink' }).click();
  await drag(word(page, 'bravo'), 'touch');
  expect(await page.evaluate(() => window.reader?.strokes)).toHaveLength(0);
});

test('the spike scrolls within its viewport and draws pages as they approach it', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 400 });
  await page.route('**/reader-pages.pdf', route => route.fulfill({
    path: 'tests/screens/reader-pages.pdf', contentType: 'application/pdf',
  }));
  await page.goto('spikes/reader/?pdf=reader-pages.pdf');
  const host = page.getByRole('main', { name: 'PDF' });
  const seventh = host.locator('[data-page="7"] img');
  await expect(host.locator('[data-page="5"] img')).toBeAttached({ timeout: 15_000 });
  expect(await host.evaluate((element) => element.scrollHeight)).toBeGreaterThan(400);
  expect(await host.evaluate((element) => element.clientHeight)).toBeLessThanOrEqual(400);
  await expect(seventh).toHaveCount(0);
  await host.evaluate((element) => {
    const target = element.querySelector('[data-page="7"]');
    if (!target) throw new Error('Expected page 7');
    element.scrollTop = target.getBoundingClientRect().top - element.getBoundingClientRect().top
      - element.clientHeight - 901;
  });
  expect(await page.evaluate(() => window.reader?.getPosition())).toBeGreaterThan(2);
  await expect(host.locator('[data-page="6"] img')).toBeAttached({ timeout: 15_000 });
  await expect(seventh).toHaveCount(0);
  await host.evaluate((element) => { element.scrollTop += 2; });
  await expect(seventh).toBeAttached({ timeout: 15_000 });
});
