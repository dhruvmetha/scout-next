import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { Stack } from '../../src/ui/Layout';
import { EmptyState } from '../../src/ui/PageState';

const meta = {
  title: 'EmptyState',
  component: EmptyState,
  args: { message: 'Your reading list is empty.' },
  decorators: [(Story) => <Stack gap="12"><Story /></Stack>],
} satisfies Meta<typeof EmptyState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {
  play: async ({ args, canvasElement }) => {
    await expect(within(canvasElement).getByText(args.message)).toBeVisible();
  },
};
