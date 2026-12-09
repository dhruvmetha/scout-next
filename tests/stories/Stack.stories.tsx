import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { Stack } from '../../src/ui/Layout';

const meta = {
  title: 'Stack',
  component: Stack,
  args: { gap: '8', children: <><div>Title</div><div>Summary</div></> },
} satisfies Meta<typeof Stack>;

export default meta;

export const Vertical: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = canvas.getByText('Title').getBoundingClientRect();
    const summary = canvas.getByText('Summary').getBoundingClientRect();

    await expect(summary.left).toBe(title.left);
    await expect(summary.top - title.bottom).toBe(8);
  },
};
