import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor, within } from 'storybook/test';
import { INITIAL_VIEWPORTS } from 'storybook/viewport';
import { ActionRow } from '../../src/ui/ActionRow';
import { IconButton } from '../../src/ui/IconButton';
import { SavePicker } from '../../src/ui/SavePicker';

const meta = {
  title: 'ActionRow',
  component: ActionRow,
  args: {
    paperId: 'sample-paper',
    isUpload: false,
    saved: false,
    read: false,
    savePending: false,
    onPass: fn(),
    onSave: fn(),
    onMarkRead: fn(),
  },
} satisfies Meta<typeof ActionRow>;

export default meta;
type Story = StoryObj<typeof meta>;

const postActions = ['Pass', 'Save', 'Mark read'];

export const Post: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole('button')).toEqual(
      postActions.map((name) => canvas.getByRole('button', { name })),
    );
  },
};

const onDownload = fn();
const onMore = fn();

export const Overview = {
  args: {
    children: <>
      <IconButton label="Download" icon="↓" onClick={onDownload} />
      <IconButton label="More" icon="⋯" onClick={onMore} />
    </>,
  },
  globals: { theme: 'light' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole('button')).toEqual(
      [...postActions, 'Download', 'More'].map((name) => canvas.getByRole('button', { name })),
    );
  },
} satisfies Story;

export const Saved: Story = {
  args: { saved: true },
  play: async ({ canvasElement }) => {
    const save = within(canvasElement).getByRole('button', { name: 'Save' });
    await expect(save).toHaveAttribute('aria-pressed', 'true');
  },
};

export const MarkedRead: Story = {
  args: { read: true },
  play: async ({ args, canvasElement, userEvent }) => {
    const markUnread = within(canvasElement).getByRole('button', { name: 'Mark unread', pressed: true });
    await userEvent.click(markUnread);
    await expect(args.onMarkRead.mock.calls).toEqual([['sample-paper']]);
  },
};

export const Passed: Story = {
  args: { passed: true },
  play: async ({ args, canvasElement, userEvent }) => {
    const passed = within(canvasElement).getByRole('button', { name: 'Passed', pressed: true });
    await userEvent.click(passed);
    await expect(args.onPass.mock.calls).toEqual([['sample-paper']]);
  },
};

export const IneligiblePass: Story = {
  args: { canPass: false, saved: true },
  play: async ({ args, canvasElement, userEvent }) => {
    const pass = within(canvasElement).getByRole('button', { name: 'Pass' });
    await expect(pass).toBeDisabled();
    await userEvent.click(pass);
    await expect(args.onPass).not.toHaveBeenCalled();
  },
};

const onPickerOpenChange = fn();

export const SaveWithPicker: Story = {
  globals: { viewport: { value: 'iphone12', isRotated: false } },
  parameters: { viewport: { options: { iphone12: INITIAL_VIEWPORTS.iphone12 } } },
  render: function Render(args) {
    const [open, setOpen] = useState(false);
    return <ActionRow {...args} renderSaveTrigger={(trigger) => (
      <SavePicker
        trigger={trigger}
        open={open}
        onOpenChange={(next) => { setOpen(next); onPickerOpenChange(next); }}
        paperId={args.paperId}
        readingList={{ id: 'reading-list', member: false }}
        personalLists={[]}
        onToggle={fn()}
        onCreate={fn()}
      />
    )} />;
  },
  play: async ({ args, canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    const save = canvas.getByRole('button', { name: 'Save' });
    await userEvent.click(save);
    await expect(await body.findByRole('dialog', { name: 'Save to' })).toBeVisible();
    await expect(body.getAllByRole('dialog')).toHaveLength(1);
    await expect(onPickerOpenChange.mock.calls).toEqual([[true]]);
    await expect(args.onSave.mock.calls).toEqual([['sample-paper']]);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(save).toHaveFocus());
  },
};

export const PendingSave: Story = {
  args: { savePending: true },
  play: async ({ args, canvasElement, userEvent }) => {
    const save = within(canvasElement).getByRole('button', { name: 'Save', busy: true });
    await expect(save).toBeDisabled();
    await userEvent.click(save);
    await expect(args.onSave).not.toHaveBeenCalled();
  },
};

export const Upload: Story = {
  args: { isUpload: true },
  play: async ({ args, canvasElement, userEvent }) => {
    const pass = within(canvasElement).getByRole('button', { name: 'Pass' });
    await expect(pass).toBeDisabled();
    await userEvent.click(pass);
    await expect(args.onPass).not.toHaveBeenCalled();
  },
};

export const ReplacedDuringPress: Story = {
  render: function Render(args) {
    const [replaced, setReplaced] = useState(false);
    return (
      <div onPointerDown={() => { setReplaced(true); }}>
        <ActionRow {...args} paperId={replaced ? 'replacement-paper' : args.paperId} saved={replaced} />
      </div>
    );
  },
  play: async ({ args, canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const original = canvas.getByRole('button', { name: 'Save', pressed: false });
    await userEvent.pointer({ target: original, keys: '[MouseLeft>]' });
    const replacement = await canvas.findByRole('button', { name: 'Save', pressed: true });
    await userEvent.pointer({ target: replacement, keys: '[/MouseLeft]' });
    await expect(args.onSave).not.toHaveBeenCalled();
    await userEvent.click(replacement);
    await expect(args.onSave.mock.calls).toEqual([['replacement-paper']]);
  },
};

export const EnlargedText: Story = {
  args: Overview.args,
  globals: { viewport: { value: 'iphone12', isRotated: false } },
  parameters: { viewport: { options: { iphone12: INITIAL_VIEWPORTS.iphone12 } } },
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    const previousSize = style.fontSize;
    style.fontSize = '150%';
    return () => { style.fontSize = previousSize; };
  },
  play: async ({ args, canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const viewportWidth = canvasElement.ownerDocument.documentElement.clientWidth;
    await expect(canvas.getByRole('button', { name: 'Pass' })).toHaveStyle({ fontSize: '22.5px' });
    const actions = [
      ['Pass', args.onPass],
      ['Save', args.onSave],
      ['Mark read', args.onMarkRead],
      ['Download', onDownload],
      ['More', onMore],
    ] as const;
    for (const [name, callback] of actions) {
      const button = canvas.getByRole('button', { name });
      const { left, right } = button.getBoundingClientRect();
      await expect(left).toBeGreaterThanOrEqual(0);
      await expect(right).toBeLessThanOrEqual(viewportWidth);
      await userEvent.tab();
      await expect(button).toHaveFocus();
      await expect(callback).not.toHaveBeenCalled();
      await userEvent.keyboard(' ');
      await expect(callback).toHaveBeenCalledTimes(1);
    }
    await expect(args.onPass.mock.calls).toEqual([['sample-paper']]);
    await expect(args.onSave.mock.calls).toEqual([['sample-paper']]);
    await expect(args.onMarkRead.mock.calls).toEqual([['sample-paper']]);
    await expect(onDownload).toHaveBeenCalledTimes(1);
    await expect(onMore).toHaveBeenCalledTimes(1);
  },
};
