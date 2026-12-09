import { describe, expect, test } from 'vitest';
import colors from '../../src/tokens/color.json';
import pairs from '../../src/tokens/contrast-pairs.json';

const themes = ['dark', 'light'] as const;
const roles = [
  'bg-canvas', 'bg-surface', 'bg-raised', 'bg-overlay',
  'text-primary', 'text-secondary', 'text-on-accent', 'divider',
  'field-edge', 'accent', 'danger', 'success', 'selected', 'focus-ring',
] as const;
const textBackgrounds = ['bg-canvas', 'bg-surface', 'bg-raised', 'bg-overlay'] as const;
type Theme = typeof themes[number];

function color(role: string, theme: Theme) {
  const entry = Object.entries(colors.color).find(([name]) => name === role)?.[1];
  if (!entry) {
    throw new Error(`Unknown colour role ${role}`);
  }
  return entry[theme].$value;
}

function luminance(components: number[]) {
  const weights = [0.2126, 0.7152, 0.0722];
  return components.reduce((sum, component, index) => {
    const linear = component <= 0.04045
      ? component / 12.92
      : ((component + 0.055) / 1.055) ** 2.4;
    return sum + linear * (weights[index] ?? 0);
  }, 0);
}

test('The pair list covers text, the accent button, selected rows and control indicators', () => {
  const required = [
    ...['text-primary', 'text-secondary', 'accent', 'danger', 'success'].flatMap((foreground) =>
      textBackgrounds.map((background) => ({ foreground, background, minimum: 4.5 }))),
    { foreground: 'text-on-accent', background: 'accent', minimum: 4.5 },
    { foreground: 'text-primary', background: 'selected', minimum: 4.5 },
    ...['field-edge', 'focus-ring'].flatMap((foreground) =>
      ['bg-canvas', 'bg-surface'].map((background) => ({ foreground, background, minimum: 3 }))),
  ];
  expect(pairs).toEqual(expect.arrayContaining(required));
});

describe.each(themes)('%s theme', (theme) => {
  test('Every colour role has an sRGB value', () => {
    expect(Object.keys(colors.color).sort()).toEqual([...roles].sort());
    for (const role of roles) {
      const value = color(role, theme);
      expect(value.colorSpace).toBe('srgb');
      expect(value.components).toHaveLength(3);
      for (const channel of value.components) {
        expect(channel).toBeGreaterThanOrEqual(0);
        expect(channel).toBeLessThanOrEqual(1);
      }
      expect(value.alpha).toBeGreaterThan(0);
      expect(value.alpha).toBeLessThanOrEqual(1);
      if (role !== 'selected') {
        expect(value.alpha).toBe(1);
      }
    }
  });

  test.each(pairs)('$foreground on $background reaches $minimum:1', ({ foreground, background, minimum }) => {
    const text = color(foreground, theme);
    expect(text.alpha).toBe(1);
    const { components, alpha } = color(background, theme);
    const surface = color('bg-surface', theme).components;
    const composite = components.map((channel, index) => {
      const under = surface[index];
      if (under === undefined) {
        throw new Error(`Missing surface channel in ${theme}`);
      }
      return channel * alpha + under * (1 - alpha);
    });
    const a = luminance(text.components);
    const b = luminance(composite);
    expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(minimum);
  });
});
