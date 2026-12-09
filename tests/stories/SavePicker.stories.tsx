import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor, within } from 'storybook/test';
import { Button } from '../../src/ui/Button';
import { SavePicker } from '../../src/ui/SavePicker';

const personalList = { id: 'list-origami', label: 'Origami', member: false };
const readingList = { id: 'reading-list', member: true };
const meta = {
  title: 'SavePicker',
  component: SavePicker,
  parameters: {
    layout: 'fullscreen',
    viewport: { options: {
      phone: { name: 'Phone', styles: { width: '390px', height: '640px' } },
      wide: { name: 'Wide', styles: { width: '1180px', height: '820px' } },
    } },
  },
  globals: { viewport: { value: 'phone' } },
  args: {
    trigger: <Button variant="secondary">Save</Button>,
    open: true,
    onOpenChange: fn(),
    paperId: 'sample-paper',
    readingList,
    personalLists: [personalList],
    onToggle: fn(),
    onCreate: fn(),
  },
  render: function Fixture(args) {
    const [open, setOpen] = useState(args.open);
    return <SavePicker {...args} open={open} onOpenChange={(next) => { setOpen(next); args.onOpenChange(next); }} />;
  },
} satisfies Meta<typeof SavePicker>;

export default meta;
type Story = StoryObj<typeof meta>;

function findPicker(canvasElement: HTMLElement) {
  return within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'Save to' });
}

export const PhoneChoices: Story = {
  args: { open: false, personalLists: [personalList, { id: 'list-bookbinding', label: 'Bookbinding', member: false }] },
  play: async ({ args, canvasElement, userEvent }) => {
    const trigger = within(canvasElement).getByRole('button', { name: 'Save' });
    await userEvent.tab();
    await userEvent.keyboard(' ');
    const picker = await findPicker(canvasElement);
    const choices = within(picker);
    const reading = choices.getByRole('button', { name: 'Reading list', pressed: true });
    const origami = choices.getByRole('button', { name: 'Origami', pressed: false });
    await expect(choices.getAllByRole('button')).toEqual([
      reading, origami, choices.getByRole('button', { name: 'Bookbinding' }),
      choices.getByRole('button', { name: '+ New list' }),
    ]);
    await waitFor(async () => {
      await expect(reading).toHaveFocus();
      await expect(picker.offsetTop + picker.offsetHeight).toBe(window.innerHeight);
    });
    await userEvent.tab();
    await expect(origami).toHaveFocus();
    await userEvent.keyboard(' ');
    await expect(args.onToggle.mock.calls).toEqual([['sample-paper', 'list-origami']]);
    await expect(picker).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(async () => { await expect(trigger).toHaveFocus(); });
    await userEvent.keyboard(' ');
  },
};

export const WideLibraryWithNotesLocked: Story = {
  globals: { theme: 'light', viewport: { value: 'wide' } },
  render: (args) => <><p>Library · Notes locked</p><SavePicker {...args} /></>,
  play: async ({ args, canvasElement, userEvent }) => {
    const picker = await findPicker(canvasElement);
    const trigger = within(canvasElement).getByRole('button', { name: 'Save' });
    const reading = within(picker).getByRole('button', { name: 'Reading list', pressed: true });
    await waitFor(async () => {
      await expect(picker).toBeVisible();
      await expect(picker.getBoundingClientRect().top).toBeGreaterThanOrEqual(trigger.getBoundingClientRect().bottom);
      await expect(reading).toHaveFocus();
    });
    await userEvent.keyboard(' ');
    await expect(args.onToggle.mock.calls).toEqual([['sample-paper', 'reading-list']]);
    await expect(picker).toBeVisible();
  },
};

export const PendingSave: Story = {
  args: { readingList: { ...readingList, pending: true } },
  play: async ({ args, canvasElement, userEvent }) => {
    const pending = within(await findPicker(canvasElement)).getByRole('button', { name: 'Reading list', busy: true });
    await expect(pending).toBeDisabled();
    await userEvent.click(pending);
    await expect(args.onToggle).not.toHaveBeenCalled();
  },
};

export const UnavailableDestination: Story = {
  args: { personalLists: [{ ...personalList, unavailable: true }] },
  play: async ({ args, canvasElement, userEvent }) => {
    const unavailable = within(await findPicker(canvasElement)).getByRole('button', { name: 'Origami' });
    await expect(unavailable).toBeDisabled();
    await userEvent.click(unavailable);
    await expect(args.onToggle).not.toHaveBeenCalled();
  },
};

export const NoPersonalLists: Story = {
  args: { personalLists: [] },
  play: async ({ canvasElement }) => {
    const choices = within(await findPicker(canvasElement));
    await expect(choices.getAllByRole('button')).toEqual([
      choices.getByRole('button', { name: 'Reading list' }), choices.getByRole('button', { name: '+ New list' }),
    ]);
  },
};

export const NewListForm: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const picker = within(await findPicker(canvasElement));
    await userEvent.click(picker.getByRole('button', { name: '+ New list' }));
    const name = picker.getByRole('textbox', { name: 'List name' });
    await expect(name).toHaveFocus();
    await expect(picker.getByRole('button', { name: 'Add' })).toBeDisabled();
    await userEvent.type(name, 'Paper kites');
  },
};

export const FailedSave: Story = {
  args: { onCreate: fn(() => Promise.reject(new Error('Fixture save failed'))) },
  play: async ({ args, canvasElement, userEvent }) => {
    const picker = within(await findPicker(canvasElement));
    await userEvent.click(picker.getByRole('button', { name: '+ New list' }));
    const name = picker.getByRole('textbox', { name: 'List name' });
    await userEvent.type(name, 'Paper kites');
    await userEvent.keyboard('{Enter}');
    await expect(await picker.findByRole('alert')).toHaveTextContent('Could not create the list. Try again.');
    await expect(args.onCreate.mock.calls).toEqual([['sample-paper', 'Paper kites']]);
    await expect(name).toHaveValue('Paper kites');
  },
};

export const CreatedList: Story = {
  play: async ({ args, canvasElement, userEvent }) => {
    const picker = within(await findPicker(canvasElement));
    await userEvent.click(picker.getByRole('button', { name: '+ New list' }));
    await userEvent.type(picker.getByRole('textbox', { name: 'List name' }), 'Paper kites');
    await userEvent.click(picker.getByRole('button', { name: 'Add' }));
    const newList = await picker.findByRole('button', { name: '+ New list' });
    await expect(newList).toHaveFocus();
    await expect(args.onCreate.mock.calls).toEqual([['sample-paper', 'Paper kites']]);
  },
};

function replacementStory(target: 'paper' | 'list'): Story {
  return {
    render: function Fixture(args) {
      const [replaced, setReplaced] = useState(false);
      return (
        <div onPointerDown={() => { setReplaced(true); }}>
          <SavePicker
            {...args}
            paperId={replaced && target === 'paper' ? 'replacement-paper' : args.paperId}
            personalLists={replaced ? [{ ...personalList, id: target === 'list' ? 'list-replacement' : personalList.id, member: true }] : args.personalLists}
          />
        </div>
      );
    },
    play: async ({ args, canvasElement, userEvent }) => {
      const choices = within(await findPicker(canvasElement));
      const original = choices.getByRole('button', { name: 'Origami', pressed: false });
      await userEvent.pointer({ target: original, keys: '[MouseLeft>]' });
      const replacement = await choices.findByRole('button', { name: 'Origami', pressed: true });
      await userEvent.pointer({ target: replacement, keys: '[/MouseLeft]' });
      await expect(args.onToggle).not.toHaveBeenCalled();
      await userEvent.click(replacement);
      await expect(args.onToggle.mock.calls).toEqual([
        target === 'paper' ? ['replacement-paper', 'list-origami'] : ['sample-paper', 'list-replacement'],
      ]);
    },
  };
}

export const PaperReplacedDuringPress = replacementStory('paper');
export const ListReplacedDuringPress = replacementStory('list');

export const LongListName: Story = {
  args: { personalLists: [{ ...personalList, label: 'Origami patterns for paper cranes, kites, boats, and lanterns' }] },
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    const previousSize = style.fontSize;
    style.fontSize = '150%';
    return () => { style.fontSize = previousSize; };
  },
  play: async ({ canvasElement }) => {
    const choices = within(await findPicker(canvasElement));
    const list = choices.getByRole('button', { name: 'Origami patterns for paper cranes, kites, boats, and lanterns' });
    await expect(list.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    await expect(choices.getByRole('button', { name: '+ New list' })).toBeVisible();
  },
};
