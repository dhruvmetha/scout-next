import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, spyOn, waitFor, within } from 'storybook/test';
import { Split } from '../../src/ui/Layout';

const meta = {
  title: 'Split',
  component: Split,
  args: {
    gap: '24',
    first: <div>Reading list</div>,
    second: <div>Overview</div>,
  },
  parameters: {
    viewport: {
      options: {
        belowSplit: { name: '819 px', styles: { width: '819px', height: '1180px' } },
        iPad: { name: 'iPad', styles: { width: '820px', height: '1180px' } },
        sidewaysPhone: { name: 'Sideways phone', styles: { width: '844px', height: '390px' } },
      },
    },
  },
  beforeEach: () => {
    if (matchMedia('(pointer: coarse) and (hover: none)').matches) return;

    // The desktop runner supplies the viewport, while this double supplies touch input.
    const match = window.matchMedia.bind(window);
    const touch = spyOn(window, 'matchMedia').mockImplementation((query) =>
      match(query.replace('(pointer: coarse) and (hover: none) and ', '')),
    );
    return () => {
      touch.mockRestore();
    };
  },
} satisfies Meta<typeof Split>;

export default meta;
type Story = StoryObj<typeof meta>;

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
  globals: { viewport: { value: 'iPad' } },
  play: async ({ canvasElement }) => {
    await expectColumns(canvasElement, true);
  },
};

export const SidewaysPhone: Story = {
  globals: { viewport: { value: 'sidewaysPhone' } },
  play: async ({ canvasElement }) => {
    await expectColumns(canvasElement, false);
  },
};
