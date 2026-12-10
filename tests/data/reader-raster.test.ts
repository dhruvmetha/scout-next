import { expect, test } from 'vitest';
import { PageImageBudget, pageCssSize, pageRasterSize } from '../../src/data/reader-raster';

test('rounds the displayed page to whole CSS pixels', () => {
  expect(pageCssSize(1835.8, 2376.2)).toEqual({ width: 1836, height: 2376 });
});

test('keeps a zoomed Letter raster below the canvas cap', () => {
  const result = pageRasterSize(1835.8, 2376.2, 2, false);
  expect(result).toEqual({ width: 3601, height: 4659 });
  expect(result.width * result.height).toBeLessThanOrEqual(16_777_216);
});

test('applies the JPEG density reduction after the canvas cap', () => {
  expect(pageRasterSize(1836, 2376, 2, true)).toEqual({
    width: 2520, height: 3262,
  });
});

test('uses the pending image bytes when a successful decode crosses the strict budget', () => {
  const budget = new PageImageBudget();
  budget.add('decoded', 160 * 1048576);
  budget.decoded();
  expect(budget.jpeg).toBe(false);
  budget.add('pending', 1);
  expect(budget.jpeg).toBe(false);
  budget.decoded();
  expect(budget.jpeg).toBe(true);
  budget.remove('decoded');
  expect(budget.jpeg).toBe(true);
});

test('excludes a failed decode after revoking its owned URL', () => {
  const budget = new PageImageBudget();
  budget.add('failed', 160 * 1048576);
  budget.add('kept', 1);
  expect(budget.remove('failed')).toBe(true);
  expect(budget.remove('failed')).toBe(false);
  budget.decoded();
  expect(budget.jpeg).toBe(false);
});
