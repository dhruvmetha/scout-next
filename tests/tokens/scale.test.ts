import { expect, test } from 'vitest';
import breakpoint from '../../src/tokens/breakpoint.json';
import elevation from '../../src/tokens/elevation.json';
import motion from '../../src/tokens/motion.json';
import radius from '../../src/tokens/radius.json';
import size from '../../src/tokens/size.json';
import space from '../../src/tokens/space.json';
import type from '../../src/tokens/type.json';

const sizes = [11, 12, 13, 15, 16, 17, 18, 20, 22, 28, 40];
const spaceSteps = [0, 2, 4, 8, 12, 16, 20, 24, 32, 40, 48];

test('Text sizes, weights, line heights and tracking stay on the scale', () => {
  for (const role of Object.values(type.type)) {
    expect(role.size.$value.unit).toBe('rem');
    expect(sizes).toContain(role.size.$value.value * 16);
    expect([400, 500, 600, 650]).toContain(role.weight.$value);
    expect([1.2, 1.35, 1.6]).toContain(role.line.$value);
    expect([0, -0.015]).toContain(role.tracking.$value);
  }
  for (const title of [type.component['paper-post-title'], type.component['overview-title']]) {
    expect(title.size.$value.unit).toBe('rem');
    expect(sizes).toContain(title.size.$value.value * 16);
    expect(title.weight.$value).toBe(400);
    expect(title.line.$value).toBe(1.2);
  }
  expect(type.responsive.reading.$value).toEqual({ value: 18 / 16, unit: 'rem' });
  expect(type.responsive['overview-title'].$value).toEqual({ value: 20 / 16, unit: 'rem' });
  expect(type.font.family.$value).toBe('Inter');
});

test('Spacing, corners and targets stay on their pixel scales', () => {
  expect(Object.entries(space.space).map(([name, token]) => {
    expect(token.$value.unit).toBe('px');
    expect(token.$value.value).toBe(Number(name));
    return token.$value.value;
  })).toEqual(spaceSteps);

  for (const token of Object.values(radius.radius)) {
    expect(token.$value.unit).toBe('px');
    expect([0, 4, 8, 12, 16, 9999]).toContain(token.$value.value);
  }
  expect(Object.values(size.size.target).map((token) => token.$value)).toEqual(
    [44, 40, 32, 24].map((value) => ({ value, unit: 'px' })),
  );
  expect(size.size.reading.$value).toEqual({ value: 640, unit: 'px' });
  expect(breakpoint.breakpoint.split.$value).toEqual({ value: 820, unit: 'px' });
});

test('Motion uses the documented durations and easing', () => {
  expect(Object.values(motion.duration).map((token) => token.$value)).toEqual(
    [110, 150, 240].map((value) => ({ value, unit: 'ms' })),
  );
  expect(motion.reduced.duration.$value).toEqual({ value: 0, unit: 'ms' });
  expect(motion.easing.standard.$value).toEqual([0.2, 0, 0.38, 0.9]);
});

test('Raised shadows use the documented geometry and opacity', () => {
  expect(elevation.elevation.flat.$value).toEqual([]);
  for (const [role, offset] of [['menu', 8], ['sheet', -8]] as const) {
    for (const [theme, alpha] of [['dark', 0.5], ['light', 0.12]] as const) {
      const shadow = elevation.elevation[role][theme].$value;
      expect(shadow.offsetX).toEqual({ value: 0, unit: 'px' });
      expect(shadow.offsetY).toEqual({ value: offset, unit: 'px' });
      expect(shadow.blur).toEqual({ value: 24, unit: 'px' });
      expect(shadow.spread).toEqual({ value: 0, unit: 'px' });
      expect(shadow.color.alpha).toBe(alpha);
    }
  }
});
