import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { Grid } from '../../src/ui/Layout';

const meta = {
  title: 'Grid',
  component: Grid,
  args: { gap: '16', children: <><div>Reading list</div><div>Robotics</div></> },
} satisfies Meta<typeof Grid>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EqualColumns: Story = {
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
  globals: { viewport: { value: 'mobile1' } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const first = canvas.getByText('Reading list').getBoundingClientRect();
    const second = canvas.getByText('Robotics').getBoundingClientRect();

    await expect(second.left).toBe(first.left);
    await expect(second.top - first.bottom).toBe(16);
  },
};
