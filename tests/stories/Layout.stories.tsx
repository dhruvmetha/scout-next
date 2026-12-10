import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor, within } from 'storybook/test';
import { Button } from '../../src/ui/Button';
import { Cluster, Grid, Split, Stack } from '../../src/ui/Layout';

export default {
  title: 'Layout',
  parameters: {
    viewport: {
      options: {
        belowSplit: { name: '819 px', styles: { width: '819px', height: '1180px' } },
        iPad: { name: 'iPad', styles: { width: '820px', height: '1180px' } },
        sidewaysPhone: { name: 'Sideways phone', styles: { width: '844px', height: '390px' } },
      },
    },
  },
} satisfies Meta;

type Story = StoryObj;

export const Vertical: Story = {
  parameters: { __id: 'stack--vertical' },
  render: () => <Stack gap="8"><div>Title</div><div>Summary</div></Stack>,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = canvas.getByText('Title').getBoundingClientRect();
    const summary = canvas.getByText('Summary').getBoundingClientRect();

    await expect(summary.left).toBe(title.left);
    await expect(summary.top - title.bottom).toBe(8);
  },
};

const label = 'Learning reliable navigation from demonstrations and sensor feedback';

export const Wrapped: Story = {
  parameters: { __id: 'cluster--wrapped' },
  render: () => <Cluster gap="12"><span>Today</span><span>{label}</span><Button variant="secondary">Save</Button></Cluster>,
  globals: { viewport: { value: 'mobile1' } },
  beforeEach: ({ canvasElement }) => {
    const root = canvasElement.ownerDocument.documentElement;
    const fontSize = root.style.fontSize;
    root.style.fontSize = '150%';
    return () => {
      root.style.fontSize = fontSize;
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const first = canvas.getByText('Today').getBoundingClientRect();
    const long = canvas.getByText(label).getBoundingClientRect();
    const last = canvas.getByRole('button', { name: 'Save' }).getBoundingClientRect();

    await expect(long.top - first.bottom).toBe(12);
    await expect(last.top - long.bottom).toBe(12);
    const edge = canvasElement.getBoundingClientRect().right;
    await expect(long.right).toBeLessThanOrEqual(edge);
    await expect(last.right).toBeLessThanOrEqual(edge);
  },
};

const grid = () => <Grid gap="16"><div>Reading list</div><div>Robotics</div></Grid>;

export const EqualColumns: Story = {
  parameters: { __id: 'grid--equal-columns' },
  render: grid,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const first = canvas.getByText('Reading list').getBoundingClientRect();
    const second = canvas.getByText('Robotics').getBoundingClientRect();

    await expect(second.top).toBe(first.top);
    await expect(second.left - first.right).toBe(16);
    await expect(second.width).toBeCloseTo(first.width, 1);
  },
};

export const Narrow: Story = {
  parameters: { __id: 'grid--narrow' },
  render: grid,
  globals: { viewport: { value: 'mobile1' } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const first = canvas.getByText('Reading list').getBoundingClientRect();
    const second = canvas.getByText('Robotics').getBoundingClientRect();

    await expect(second.left).toBe(first.left);
    await expect(second.top - first.bottom).toBe(16);
  },
};

const split = () => <Split gap="24" first={<div>Reading list</div>} second={<div>Overview</div>} />;

async function expectColumns(canvasElement: HTMLElement, twoPane: boolean) {
  const canvas = within(canvasElement);
  const first = canvas.getByText('Reading list');
  const second = canvas.getByText('Overview');

  await waitFor(async () => {
    const list = first.getBoundingClientRect();
    const detail = second.getBoundingClientRect();
    if (twoPane) {
      await expect(detail.top).toBe(list.top);
      await expect(detail.left - list.right).toBeCloseTo(24, 1);
      await expect(list.width).toBeLessThan(detail.width);
    } else {
      await expect(detail.left).toBe(list.left);
      await expect(detail.top - list.bottom).toBe(24);
    }
  });
}

export const BelowBreakpoint: Story = {
  parameters: { __id: 'split--below-breakpoint' },
  render: split,
  globals: { viewport: { value: 'belowSplit' } },
  play: async ({ canvasElement }) => {
    await expectColumns(canvasElement, false);
    if (import.meta.env.MODE !== 'test') return;

    const { page } = await import('vitest/browser');
    await page.viewport(820, 1180);
    try {
      await expectColumns(canvasElement, true);
    } finally {
      await page.viewport(819, 1180);
    }
    await expectColumns(canvasElement, false);
  },
};

export const AtBreakpoint: Story = {
  parameters: { __id: 'split--at-breakpoint' },
  render: split,
  globals: { viewport: { value: 'iPad' } },
  play: async ({ canvasElement }) => {
    await expectColumns(canvasElement, true);
  },
};

export const SidewaysPhone: Story = {
  parameters: { __id: 'split--sideways-phone', touch: true },
  render: split,
  globals: { viewport: { value: 'sidewaysPhone' } },
  play: async ({ canvasElement }) => {
    if (import.meta.env.MODE === 'test') await expect(matchMedia('(pointer: coarse) and (hover: none)').matches).toBe(true);
    await expectColumns(canvasElement, false);
  },
};
