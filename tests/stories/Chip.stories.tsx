import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, within } from 'storybook/test';
import { Chip } from '../../src/ui/Chip';

const meta = {
  title: 'Chip',
  component: Chip,
  args: { label: 'Robotics' },
} satisfies Meta<typeof Chip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Plain: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Robotics')).toBeVisible();
    await expect(canvas.queryByRole('button')).not.toBeInTheDocument();
  },
};

export const Removable: Story = {
  args: { onRemove: fn() },
  globals: { theme: 'light' },
  play: async ({ args, canvasElement, userEvent }) => {
    const remove = within(canvasElement).getByRole('button', { name: 'Remove Robotics' });
    const target = matchMedia('(pointer: fine)').matches ? 32 : 44;
    const { width, height } = remove.getBoundingClientRect();
    await expect(width).toBeGreaterThanOrEqual(target);
    await expect(height).toBeGreaterThanOrEqual(target);
    await userEvent.click(remove);
    await expect(args.onRemove).toHaveBeenCalledTimes(1);
  },
};

export const OpenAndRemove: Story = {
  args: { onOpen: fn(), onRemove: fn() },
  play: async ({ args, canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const open = canvas.getByRole('button', { name: 'Robotics' });
    const remove = canvas.getByRole('button', { name: 'Remove Robotics' });
    const target = matchMedia('(pointer: fine)').matches ? 32 : 44;
    const { width, height } = open.getBoundingClientRect();
    await expect(width).toBeGreaterThanOrEqual(target);
    await expect(height).toBeGreaterThanOrEqual(target);
    open.focus();
    await userEvent.tab();
    await expect(remove).toHaveFocus();
    await userEvent.tab({ shift: true });
    await expect(open).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(args.onOpen).toHaveBeenCalledTimes(1);
    await expect(args.onRemove).not.toHaveBeenCalled();
    await userEvent.tab();
    await userEvent.keyboard('{Enter}');
    await expect(args.onOpen).toHaveBeenCalledTimes(1);
    await expect(args.onRemove).toHaveBeenCalledTimes(1);
  },
};
