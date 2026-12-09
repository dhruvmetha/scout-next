import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, within } from 'storybook/test';
import { Stack } from '../../src/ui/Layout';
import { UndoToast } from '../../src/ui/UndoToast';

const meta = {
  title: 'UndoToast',
  component: UndoToast,
  args: {
    message: 'Added “Learning a stable grasp” to Reading list.',
    operationId: 'sample-add',
    onUndo: fn(),
  },
  decorators: [(Story) => <Stack gap="12"><Story /></Stack>],
} satisfies Meta<typeof UndoToast>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Added: Story = {
  play: async ({ args, canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status')).toHaveTextContent(args.message);
    await userEvent.click(canvas.getByRole('button', { name: 'Undo' }));
    await expect(args.onUndo.mock.calls).toEqual([['sample-add']]);
  },
};

export const Removed: Story = {
  args: { message: 'Removed “Learning a stable grasp” from Reading list.', operationId: 'sample-remove' },
};

export const Renamed: Story = {
  args: { message: 'Renamed “Robot hands” to “Grippers”.', operationId: 'sample-rename' },
};

export const Deleted: Story = {
  args: { message: 'Deleted “Grippers”.', operationId: 'sample-delete' },
  globals: { theme: 'light' },
};

const replacementMessage = 'Added “Soft grippers” to Reading list.';

export const ReplacedDuringPress: Story = {
  render: function ReplacedDuringPress(args) {
    const [replaced, setReplaced] = useState(false);
    return (
      <div onPointerDown={() => { setReplaced(true); }}>
        <UndoToast
          message={replaced ? replacementMessage : args.message}
          operationId={replaced ? 'sample-replacement' : args.operationId}
          onUndo={args.onUndo}
        />
      </div>
    );
  },
  play: async ({ args, canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    await userEvent.pointer({ keys: '[MouseLeft>]', target: canvas.getByRole('button', { name: 'Undo' }) });
    await expect(canvas.getByRole('status')).toHaveTextContent(replacementMessage);
    await userEvent.pointer({ keys: '[/MouseLeft]', target: canvas.getByRole('button', { name: 'Undo' }) });
    await expect(args.onUndo).not.toHaveBeenCalled();
  },
};
