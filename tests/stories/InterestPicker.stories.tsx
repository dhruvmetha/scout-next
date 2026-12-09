import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor, within } from 'storybook/test';
import { InterestPicker } from '../../src/ui/InterestPicker';

const rows = [
  { id: 'paper-moons', label: 'Paper moons', group: 'Core', remaining: 2 },
  { id: 'folded-stars', label: 'Folded stars', group: 'Related', remaining: 0 },
];

const meta = {
  title: 'InterestPicker',
  component: InterestPicker,
  args: { selectedId: 'paper-moons', rows, onChange: fn() },
  parameters: { viewport: { options: { phone: { name: 'Phone', styles: { width: '390px', height: '640px' } } } } },
  globals: { viewport: { value: 'phone' } },
  render: function ControlledPicker(args) {
    const [selectedId, setSelectedId] = useState(args.selectedId);
    return <InterestPicker {...args} selectedId={selectedId} onChange={(id) => { setSelectedId(id); args.onChange(id); }} />;
  },
} satisfies Meta<typeof InterestPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Selected: Story = {
  play: async ({ canvasElement, userEvent, args }) => {
    const trigger = within(canvasElement).getByRole('button', { name: 'Paper moons' });
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.tab();
    await userEvent.keyboard('{Enter}');
    await page.findByRole('dialog', { name: "Today's interests" });
    await userEvent.keyboard('{Escape}');
    await expect(page.queryByRole('dialog')).toBeNull();
    await waitFor(async () => { await expect(trigger).toHaveFocus(); });
    await expect(args.onChange).not.toHaveBeenCalled();
  },
};

const longLabel = 'Paper moons folded from maps of imaginary mountains, rivers, forests and coastlines';

export const LongName: Story = {
  args: { rows: [{ id: 'paper-moons', label: longLabel, group: 'Core', remaining: 2 }] },
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    style.fontSize = '150%';
    return () => { style.removeProperty('font-size'); };
  },
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByRole('button', { name: longLabel });
    const label = within(trigger).getByText(longLabel);
    await expect(label).toHaveStyle({ whiteSpace: 'nowrap', textOverflow: 'ellipsis' });
    await expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
    await expect(trigger.getBoundingClientRect().right).toBeLessThanOrEqual(canvasElement.getBoundingClientRect().right);
  },
};

export const Open: Story = {
  play: async ({ canvasElement, userEvent, args }) => {
    const trigger = within(canvasElement).getByRole('button', { name: 'Paper moons' });
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(trigger);
    const dialog = within(await page.findByRole('dialog', { name: "Today's interests" }));
    await expect(dialog.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Core', 'Related']);
    await expect(dialog.getByRole('button', { name: 'Paper moons (2 left)', current: true })).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'Folded stars (Done)' }));
    await expect(args.onChange.mock.calls).toEqual([['folded-stars']]);
    await expect(page.queryByRole('dialog')).toBeNull();
    await waitFor(async () => { await expect(trigger).toHaveFocus(); });
    await expect(trigger).toHaveAccessibleName('Folded stars');
    await userEvent.keyboard('{Enter}');
    await page.findByRole('button', { name: 'Folded stars (Done)', current: true });
  },
};

export const CompletedDark: Story = {
  args: { selectedId: 'folded-stars' },
  globals: { theme: 'dark' },
  play: async ({ canvasElement, userEvent, globals }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Folded stars' }));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: "Today's interests" });
    const done = within(dialog).getByRole('button', { name: 'Folded stars (Done)', current: true });
    await expect(done).toHaveFocus();
    await expect(done).toHaveStyle(globals.theme === 'light'
      ? { color: 'rgb(15, 20, 25)', backgroundColor: 'rgb(247, 249, 250)' }
      : { color: 'rgb(231, 233, 234)', backgroundColor: 'rgb(22, 24, 28)' });
  },
};

export const CompletedLight: Story = { ...CompletedDark, globals: { theme: 'light' } };

export const Empty: Story = {
  args: { selectedId: null, rows: [] },
  play: async ({ canvasElement, args }) => {
    await expect(within(canvasElement).queryByRole('button')).toBeNull();
    await expect(args.onChange).not.toHaveBeenCalled();
  },
};
