import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { Cluster } from '../../src/ui/Layout';

const label = 'Learning reliable navigation from demonstrations and sensor feedback';
const meta = {
  title: 'Cluster',
  component: Cluster,
  args: { gap: '12', children: <><span>Today</span><span>{label}</span><button type="button">Save</button></> },
} satisfies Meta<typeof Cluster>;

export default meta;

export const Wrapped: StoryObj<typeof meta> = {
  globals: { viewport: { value: 'mobile1' } },
  parameters: { largeText: true },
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
