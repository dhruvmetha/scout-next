import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { Button } from '../../src/ui/Button';
import { Cluster } from '../../src/ui/Layout';

const label = 'Learning reliable navigation from demonstrations and sensor feedback';
const meta = {
  title: 'Cluster',
  component: Cluster,
  args: { gap: '12', children: <><span>Today</span><span>{label}</span><Button variant="secondary">Save</Button></> },
} satisfies Meta<typeof Cluster>;

export default meta;

export const Wrapped: StoryObj<typeof meta> = {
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
