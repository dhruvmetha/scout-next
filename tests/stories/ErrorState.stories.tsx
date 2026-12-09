import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, within } from 'storybook/test';
import { Button } from '../../src/ui/Button';
import { Stack } from '../../src/ui/Layout';
import { ErrorState } from '../../src/ui/PageState';

const retry = fn();
const meta = {
  title: 'ErrorState',
  component: ErrorState,
  args: {
    message: 'Couldn’t load your reading list.',
    action: <Button variant="secondary" onClick={retry}>Retry</Button>,
  },
  decorators: [(Story) => <Stack gap="12"><Story /></Stack>],
} satisfies Meta<typeof ErrorState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Retryable: Story = {
  play: async ({ args, canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('alert')).toHaveTextContent(args.message);
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(retry).toHaveBeenCalledTimes(1);
  },
};
