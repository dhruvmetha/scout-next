import { expect, expectTypeOf, test } from 'vitest';
import breakpoint from '../../src/tokens/breakpoint.json';
import elevation from '../../src/tokens/elevation.json';
import motion from '../../src/tokens/motion.json';
import radius from '../../src/tokens/radius.json';
import size from '../../src/tokens/size.json';
import space from '../../src/tokens/space.json';
import type from '../../src/tokens/type.json';
import type { LayoutGap } from '../../src/ui/Layout';
import { srgb, table, tokenSection, tokenValues } from './design';

const other = new Map(table('Other tokens').map(([kind, , values]) => [kind, values ?? '']));
const px = (value: number) => ({ value, unit: 'px' });
const rem = (value: string | undefined) => ({ value: Number(value) / 16, unit: 'rem' });

function namedDimensions(values: string, unit: string) {
  return Object.fromEntries([...values.matchAll(/([a-z]+) (\d+)/g)].map(([, role = '', value]) => [
    role, { value: Number(value), unit },
  ]));
}

test('Type roles and component type tokens match DESIGN.md', () => {
  const responsive: Record<string, ReturnType<typeof rem>> = {};
  const roles = Object.fromEntries(table('Type roles').map(([role = '', sizes = '', line, weight, tracking]) => {
    const [base, wide] = sizes.split(/, | from /);
    if (wide) responsive[role] = rem(wide);
    return [role, {
      size: rem(base), line: Number(line), weight: Number(weight),
      tracking: tracking === 'normal' ? 0 : Number.parseFloat(tracking ?? ''),
    }];
  }));
  const component = Object.fromEntries([...tokenSection.matchAll(
    /^- (\w+) title: (\d+)(?: on a phone and (\d+) from \d+ px)?, line ([\d.]+), weight (\d+)\./gm,
  )].map(([, name = '', base, wide, line, weight]) => {
    const role = `${name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()}-title`;
    if (wide) responsive[role] = rem(wide);
    return [role, { size: rem(base), line: Number(line), weight: Number(weight) }];
  }));
  const family = tokenSection.match(/^(\w+)\. CSS names `--type-/m)?.[1];
  expect(tokenValues(type)).toStrictEqual({ type: roles, component, responsive, font: { family } });
});

test('Spacing, corners and targets stay on the documented pixel scales', () => {
  const steps = other.get('Spacing')?.split(' px')[0]?.split(', ') ?? [];
  expect(tokenValues(space)).toStrictEqual({ space: Object.fromEntries(steps.map((step) => [step, px(Number(step))])) });
  expect(tokenValues(radius)).toStrictEqual({ radius: namedDimensions(other.get('Corners') ?? '', 'px') });
  const reading = tokenSection.match(/^Reading columns stop at (\d+) px/m)?.[1];
  expect(tokenValues(size)).toStrictEqual({
    size: { target: namedDimensions(other.get('Targets') ?? '', 'px'), reading: px(Number(reading)) },
  });
});

test('Breakpoints match the documented split width and sideways phone condition', () => {
  const [, split = '', sidewaysPhone] = other.get('Breakpoint')?.match(/^(\d+)px[^`]+`([^`]+)`/) ?? [];
  expect(tokenValues(breakpoint)).toStrictEqual({
    breakpoint: { split: px(Number(split)), 'sideways-phone': sidewaysPhone },
  });
});

test('Layout gaps accept spacing steps except the optical step', () => {
  expectTypeOf<LayoutGap>().toExtend<string>();
  expectTypeOf<'6px'>().not.toExtend<LayoutGap>();
  expectTypeOf<'2'>().not.toExtend<LayoutGap>();
});

test('Motion uses the documented durations and easing', () => {
  const values = other.get('Motion') ?? '';
  const reduced = values.match(/Reduced motion sets every duration to (\d+)ms/)?.[1];
  expect(tokenValues(motion)).toStrictEqual({
    duration: namedDimensions(values.split(';')[0] ?? '', 'ms'),
    easing: { standard: values.match(/cubic-bezier\(([^)]+)\)/)?.[1]?.split(',').map(Number) },
    reduced: { duration: { value: Number(reduced), unit: 'ms' } },
  });
});

test('Elevation uses the documented shadows and drawer scrim', () => {
  const values = other.get('Elevation') ?? '';
  const colors = [...values.matchAll(/(rgba\([^)]+\)) (dark|light)/g)]
    .map(([, value = '', theme = '']) => [theme, srgb(value)] as const);
  const shadows = Object.fromEntries<unknown>([...values.matchAll(/(\w+) (none|`[^`]+`)/g)].map(([, role = '', value = '']) => {
    if (value === 'none') return [role, []];
    const [offsetX, offsetY, blur, spread = 0] = (value.match(/-?\d+/g) ?? []).map(Number);
    return [role, Object.fromEntries(colors.map(([theme, color]) => [theme, {
      color, offsetX: px(Number(offsetX)), offsetY: px(Number(offsetY)), blur: px(Number(blur)), spread: px(spread),
    }]))];
  }));
  expect(tokenValues(elevation)).toStrictEqual({
    elevation: shadows,
    drawer: { scrim: srgb(values.match(/drawer keeps its (\w+) scrim/)?.[1] ?? '') },
  });
});
