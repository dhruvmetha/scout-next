import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import venues from '../../src/data/formats/venues.json' with { type: 'json' };
import { orderCases } from '../parity/order-cases';
import { classicOrder } from './classic-order';

test.use({ serviceWorkers: 'block' });

test('venue rules match the Classic configuration', async () => {
  const classicRoot = process.env.CLASSIC_ROOT;
  if (!classicRoot) throw new Error('Set CLASSIC_ROOT to the frozen r49 Classic checkout');
  const classic: unknown = JSON.parse(await readFile(join(classicRoot, 'scholar.config.json'), 'utf8'));
  expect(classic).toHaveProperty('venues', venues);
});

for (const orderCase of orderCases) {
  test(orderCase.name, async ({ page }) => {
    const { ids, split } = await classicOrder(page, orderCase);
    expect(split === null ? ids : ids.slice(0, split)).toEqual(orderCase.classicIds);
    if (split !== null) expect(ids.length).toBeGreaterThan(split);
  });
}
