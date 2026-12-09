import { createRef } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, within } from 'storybook/test';
import { IconButton } from '../../src/ui/IconButton';

const ref = createRef<HTMLButtonElement>();
const meta = {
  title: 'IconButton',
  component: IconButton,
  args: { label: 'More actions', icon: '⋯', ref, onClick: fn() },
} satisfies Meta<typeof IconButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Named: Story = {
  play: async ({ args, canvasElement, userEvent }) => {
    const button = within(canvasElement).getByRole('button', { name: 'More actions' });
    await expect(ref.current).toBe(button);
    const target = matchMedia('(pointer: fine)').matches ? 40 : 44;
    const { width, height } = button.getBoundingClientRect();
    await expect(width).toBeGreaterThanOrEqual(target);
    await expect(height).toBeGreaterThanOrEqual(target);
    await userEvent.click(button);
    await expect(args.onClick).toHaveBeenCalledTimes(1);
  },
};
