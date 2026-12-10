import { expect, test } from '@playwright/test';
import { orderCases } from '../parity/order-cases';
import { classicOrder } from './classic-order';

test.use({ serviceWorkers: 'block' });

for (const orderCase of orderCases) {
  test(orderCase.name, async ({ page }) => {
    const { ids, split } = await classicOrder(page, orderCase);
    expect(split === null ? ids : ids.slice(0, split)).toEqual(orderCase.classicIds);
    if (split !== null) expect(ids.length).toBeGreaterThan(split);
  });
}
