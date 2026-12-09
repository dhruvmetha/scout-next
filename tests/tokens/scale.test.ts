import { expect, test } from 'vitest';
import breakpoint from '../../src/tokens/breakpoint.json';
import elevation from '../../src/tokens/elevation.json';
import motion from '../../src/tokens/motion.json';
import radius from '../../src/tokens/radius.json';
import size from '../../src/tokens/size.json';
import space from '../../src/tokens/space.json';
import type from '../../src/tokens/type.json';

const spaceSteps = [0, 2, 4, 8, 12, 16, 20, 24, 32, 40, 48];

test('Type roles use the approved sizes, line heights, weights and tracking', () => {
  expect(Object.fromEntries(Object.entries(type.type).map(([name, role]) => {
    expect(role.size.$value.unit).toBe('rem');
    return [name, [role.size.$value.value * 16, role.line.$value, role.weight.$value, role.tracking.$value]];
  }))).toEqual({
    display: [40, 1.2, 650, -0.015],
    'title-1': [28, 1.2, 650, -0.015],
    'title-2': [22, 1.2, 650, -0.015],
    'title-3': [20, 1.2, 600, 0],
    headline: [17, 1.2, 650, -0.015],
    reading: [17, 1.6, 400, 0],
    body: [15, 1.6, 400, 0],
    callout: [16, 1.35, 600, 0],
    subhead: [15, 1.35, 500, 0],
    footnote: [13, 1.35, 400, 0],
    caption: [12, 1.35, 600, 0],
    'caption-2': [11, 1.35, 600, 0],
  });
  for (const [name, size] of [['paper-post-title', 15], ['overview-title', 17]] as const) {
    const title = type.component[name];
    expect(title.size.$value).toEqual({ value: size / 16, unit: 'rem' });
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

  expect(Object.fromEntries(Object.entries(radius.radius).map(([name, token]) => {
    expect(token.$value.unit).toBe('px');
    return [name, token.$value.value];
  }))).toEqual({ row: 0, small: 4, field: 8, card: 12, menu: 12, sheet: 16, pill: 9999 });
  expect(Object.fromEntries(Object.entries(size.size.target).map(([name, token]) => {
    expect(token.$value.unit).toBe('px');
    return [name, token.$value.value];
  }))).toEqual({ touch: 44, pointer: 40, compact: 32, min: 24 });
  expect(size.size.reading.$value).toEqual({ value: 640, unit: 'px' });
  expect(breakpoint.breakpoint.split.$value).toEqual({ value: 820, unit: 'px' });
});

test('Motion uses the documented durations and easing', () => {
  expect(Object.fromEntries(Object.entries(motion.duration).map(([name, token]) => {
    expect(token.$value.unit).toBe('ms');
    return [name, token.$value.value];
  }))).toEqual({ feedback: 110, menu: 150, sheet: 240 });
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
