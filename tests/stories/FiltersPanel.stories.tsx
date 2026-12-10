import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor, within } from 'storybook/test';
import { FiltersPanel, type FiltersDraft } from '../../src/ui/FiltersPanel';

const meta = {
  title: 'FiltersPanel',
  component: FiltersPanel,
  parameters: {
    layout: 'fullscreen',
    viewport: {
      options: {
        phone: { name: 'Phone', styles: { width: '390px', height: '640px' } },
        tallPhone: { name: 'Tall phone', styles: { width: '390px', height: '820px' } },
        wide: { name: 'Wide', styles: { width: '1180px', height: '820px' } },
      },
    },
  },
  globals: { viewport: { value: 'phone' } },
  args: {
    open: true,
    interests: [
      { id: 'planning', label: 'Planning', count: 0, checked: false, group: 'Related' },
      { id: 'mapping', label: 'Mapping', count: 1, checked: true, group: 'Core' },
      { id: 'grasping', label: 'Grasping', count: 2, checked: false, group: 'Core' },
    ],
    venues: [
      { id: 'orbit', label: 'Orbit Workshop', count: 1, checked: true },
      ...['Birch', 'Cove', 'Dune', 'Echo', 'Flint', 'Kite Symposium on Autonomous Field Research'].map((label) =>
        ({ id: label, label, count: 2, checked: false }),
      ),
    ],
    years: [2025, 2024, 2023, 2021],
    sinceYears: [2025, 2024, 2023, 2021],
    year: { mode: 'any' },
    matchingCount: 1,
    onOpen: fn(),
    onDraftChange: fn(),
    onClear: fn(),
    onApply: fn(),
    onDismiss: fn(),
  },
  render: function Render(args) {
    const [open, setOpen] = useState(args.open);
    const [applied, setApplied] = useState<FiltersDraft>(() => ({
      interestIds: args.interests.filter(({ checked }) => checked).map(({ id }) => id),
      venueIds: args.venues.filter(({ checked }) => checked).map(({ id }) => id),
      year: args.year,
      ...(args.show && { show: args.show }),
      ...(args.lists && { listIds: args.lists.filter(({ checked }) => checked).map(({ id }) => id) }),
    }));
    const [draft, setDraft] = useState(applied);
    return (
      <FiltersPanel
        {...args}
        open={open}
        appliedCount={applied.interestIds.length + applied.venueIds.length + (applied.listIds?.length ?? 0)
          + Number(applied.year.mode !== 'any') + Number(!!applied.show && applied.show !== 'all')}
        interests={args.interests.map((choice) => ({
          ...choice,
          checked: draft.interestIds.includes(choice.id),
          count: choice.id === 'mapping' && !draft.interestIds.includes(choice.id) ? 2 : choice.count,
        }))}
        venues={args.venues.map((choice) => ({ ...choice, checked: draft.venueIds.includes(choice.id) }))}
        year={draft.year}
        {...(draft.show && { show: draft.show })}
        {...(args.lists && {
          lists: args.lists.map((choice) => ({ ...choice, checked: draft.listIds?.includes(choice.id) ?? false })),
        })}
        matchingCount={draft.interestIds.includes('planning') ? 0 : draft.venueIds.length ? args.matchingCount : 3}
        onOpen={() => { setOpen(true); args.onOpen(); }}
        onDraftChange={(next) => { setDraft(next); args.onDraftChange(next); }}
        onClear={() => {
          setDraft({
            interestIds: [], venueIds: [], year: { mode: 'any' },
            ...(draft.show && { show: 'all' }),
            ...(draft.listIds && { listIds: [] }),
          });
          args.onClear();
        }}
        onApply={() => { setApplied(draft); setOpen(false); args.onApply(); }}
        onDismiss={() => { setDraft(applied); setOpen(false); args.onDismiss(); }}
      />
    );
  },
} satisfies Meta<typeof FiltersPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

async function filters(canvasElement: HTMLElement) {
  return within(await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'Filters' }));
}

export const PhoneForm: Story = {
  args: { venues: meta.args.venues.slice(0, 1) },
  globals: { viewport: { value: 'tallPhone' } },
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    style.setProperty('--safe-area-top', '24px');
    style.setProperty('--safe-area-bottom', '34px');
    return () => {
      style.removeProperty('--safe-area-top');
      style.removeProperty('--safe-area-bottom');
    };
  },
  play: async ({ canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'Filters' });
    await expect(dialog.offsetTop).toBe(24);
    await expect(dialog.offsetTop + dialog.offsetHeight).toBe(window.innerHeight);
    const panel = within(dialog);
    const apply = panel.getByRole('button', { name: 'Show 1 paper' });
    await waitFor(async () => {
      await expect(apply.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight - 34);
    });
    await expect(panel.getAllByRole('group')).toEqual(
      ['Interest', 'Venue', 'Year'].map((name) => panel.getByRole('group', { name })),
    );
    const interest = within(panel.getByRole('group', { name: 'Interest' }));
    await expect(interest.getAllByRole('heading')).toEqual(
      ['Core', 'Related'].map((name) => interest.getByRole('heading', { name })),
    );
    await expect(interest.getAllByRole('checkbox')).toEqual(
      ['Mapping 1', 'Grasping 2', 'Planning 0'].map((name) => interest.getByRole('checkbox', { name })),
    );
    await expect(panel.getByRole('checkbox', { name: 'Mapping 1' })).toBeChecked();
    await expect(panel.getByRole('checkbox', { name: 'Orbit Workshop 1' })).toBeChecked();
    await expect(panel.getByRole('checkbox', { name: 'Planning 0' })).toBeEnabled();
  },
};

export const SearchForm: Story = {
  args: {
    interests: meta.args.interests.filter(({ group }) => group === 'Core'),
    show: 'all',
    lists: [{ id: 'field-notes', label: 'Field notes', checked: false }],
  },
  play: async ({ args, canvasElement, userEvent }) => {
    const panel = await filters(canvasElement);
    await expect(panel.getAllByRole('group')).toEqual(
      ['Show', 'Interest', 'Venue', 'Year', 'Lists'].map((name) => panel.getByRole('group', { name })),
    );
    await expect(panel.queryByRole('heading', { name: 'Related' })).not.toBeInTheDocument();
    const show = within(panel.getByRole('group', { name: 'Show' }));
    await expect(show.getAllByRole('radio')).toEqual(
      ['All', 'Unread', 'Read'].map((name) => show.getByRole('radio', { name })),
    );
    await expect(show.getByRole('radio', { name: 'All' })).toBeChecked();
    await userEvent.click(show.getByRole('radio', { name: 'Unread' }));
    await expect(show.getByRole('radio', { checked: true })).toBe(show.getByRole('radio', { name: 'Unread' }));
    await expect(panel.getByRole('checkbox', { name: 'Mapping 1' })).toBeVisible();
    await expect(panel.getByRole('checkbox', { name: 'Orbit Workshop 1' })).toBeVisible();
    const list = within(panel.getByRole('group', { name: 'Lists' })).getByRole('checkbox', { name: 'Field notes' });
    await userEvent.click(list);
    await expect(list).toBeChecked();
    await expect(args.onDraftChange.mock.calls).toEqual([
      [{ interestIds: ['mapping'], venueIds: ['orbit'], year: { mode: 'any' }, show: 'unread', listIds: [] }],
      [{ interestIds: ['mapping'], venueIds: ['orbit'], year: { mode: 'any' }, show: 'unread', listIds: ['field-notes'] }],
    ]);
    await expect(args.onApply).not.toHaveBeenCalled();
  },
};

export const WideForm: Story = {
  globals: { viewport: { value: 'wide' }, theme: 'light' },
  play: async ({ args, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const dialog = await page.findByRole('dialog', { name: 'Filters' });
    const trigger = within(canvasElement).getByRole('button', { name: /^Filters 2$/ });
    await expect(within(trigger).getByText('2')).toBeVisible();
    await waitFor(async () => {
      const panel = dialog.getBoundingClientRect();
      const opener = trigger.getBoundingClientRect();
      await expect(panel.top - opener.bottom).toBeGreaterThanOrEqual(0);
      await expect(panel.top - opener.bottom).toBeLessThanOrEqual(8);
      await expect(panel.left).toBeLessThan(opener.right);
    });
    const panel = within(dialog);
    await userEvent.click(panel.getByRole('checkbox', { name: 'Mapping 1' }));
    await expect(within(trigger).getByText('2')).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Show 1 paper' }));
    await expect(args.onApply).toHaveBeenCalledTimes(1);
    await expect(args.onDismiss).not.toHaveBeenCalled();
    await waitFor(async () => { await expect(page.queryByRole('dialog', { name: 'Filters' })).not.toBeInTheDocument(); });
    await expect(within(trigger).getByText('1')).toBeVisible();
    await expect(trigger).toHaveAccessibleName('Filters 1');
    await userEvent.click(trigger);
    await page.findByRole('dialog', { name: 'Filters' });
  },
};

export const DraftEdit: Story = {
  play: async ({ args, canvasElement, userEvent }) => {
    const panel = await filters(canvasElement);
    panel.getByRole('checkbox', { name: 'Mapping 1' }).focus();
    await userEvent.keyboard(' ');
    const mapping = panel.getByRole('checkbox', { name: 'Mapping 2' });
    await expect(mapping).not.toBeChecked();
    await expect(mapping).toHaveFocus();
    await expect(args.onDraftChange.mock.calls).toEqual([[{ interestIds: [], venueIds: ['orbit'], year: { mode: 'any' } }]]);
    await expect(args.onApply).not.toHaveBeenCalled();
  },
};

export const ClearedDraft: Story = {
  args: { year: { mode: 'since', since: 2024 } },
  play: async ({ args, canvasElement, userEvent }) => {
    const panel = await filters(canvasElement);
    await userEvent.click(panel.getByRole('button', { name: 'Clear all' }));
    await expect(args.onClear).toHaveBeenCalledTimes(1);
    await expect(panel.queryByRole('checkbox', { checked: true })).not.toBeInTheDocument();
    await expect(panel.getByRole('button', { name: 'Any time', pressed: true })).toBeInTheDocument();
    await expect(panel.getByRole('button', { name: 'Show 3 papers' })).toBeEnabled();
    await expect(args.onApply).not.toHaveBeenCalled();
  },
};

export const DismissedDraft: Story = {
  play: async ({ args, canvasElement, userEvent }) => {
    const panel = await filters(canvasElement);
    await userEvent.click(panel.getByRole('checkbox', { name: 'Orbit Workshop 1' }));
    await expect(args.onDraftChange.mock.calls).toEqual([[{ interestIds: ['mapping'], venueIds: [], year: { mode: 'any' } }]]);
    await userEvent.keyboard('{Escape}');
    await expect(args.onDismiss).toHaveBeenCalledTimes(1);
    const trigger = within(canvasElement).getByRole('button', { name: /^Filters 2$/ });
    await waitFor(async () => { await expect(trigger).toHaveFocus(); });
    await userEvent.click(trigger);
    const restored = await within(canvasElement.ownerDocument.body).findByRole('checkbox', { name: 'Orbit Workshop 1' });
    await expect(restored).toBeChecked();
  },
};

export const AllVenues: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'Filters' });
    const venue = within(within(dialog).getByRole('group', { name: 'Venue' }));
    await expect(venue.getAllByRole('checkbox')).toHaveLength(6);
    await userEvent.click(venue.getByRole('button', { name: 'Show all 7 venues' }));
    await expect(venue.getAllByRole('checkbox')).toHaveLength(7);
    await expect(venue.getByRole('checkbox', { name: /Kite Symposium/ })).toBeVisible();
    await expect(venue.getByRole('searchbox', { name: 'Search venues' })).toHaveFocus();
    await canvasElement.ownerDocument.fonts.ready;
    // Keep the expanded choices and footer in view after the browser scrolls to the search box.
    dialog.scrollTop = dialog.scrollHeight - dialog.clientHeight - Number.parseFloat(getComputedStyle(dialog).paddingBlockEnd);
  },
};

export const VenueSearchNoMatch: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const panel = await filters(canvasElement);
    const venue = within(panel.getByRole('group', { name: 'Venue' }));
    const search = venue.getByRole('searchbox', { name: 'Search venues' });
    await userEvent.type(search, '  kITE  ');
    await expect(venue.getAllByRole('checkbox')).toEqual([venue.getByRole('checkbox', { name: /Kite Symposium/ })]);
    await userEvent.clear(search);
    await userEvent.type(search, 'moon');
    await expect(venue.getByText('No venue matches.')).toBeVisible();
    await expect(venue.queryByRole('checkbox')).not.toBeInTheDocument();
    await expect(search).toHaveFocus();
  },
};

export const CustomRange: Story = {
  play: async ({ args, canvasElement, userEvent }) => {
    const panel = await filters(canvasElement);
    await userEvent.click(panel.getByRole('button', { name: 'Since 2024' }));
    await expect(args.onDraftChange).toHaveBeenLastCalledWith({
      interestIds: ['mapping'], venueIds: ['orbit'], year: { mode: 'since', since: 2024 },
    });
    await userEvent.click(panel.getByRole('button', { name: 'Custom range' }));
    const from = panel.getByRole('combobox', { name: 'From' });
    const to = panel.getByRole('combobox', { name: 'To' });
    await expect(from).toHaveValue('2021');
    await expect(to).toHaveValue('2025');
    await userEvent.selectOptions(from, '2023');
    await userEvent.selectOptions(to, '2024');
    await expect(args.onDraftChange).toHaveBeenLastCalledWith({
      interestIds: ['mapping'], venueIds: ['orbit'], year: { mode: 'range', from: 2023, to: 2024 },
    });
  },
};

export const NoPapersMatch: Story = {
  play: async ({ args, canvasElement, userEvent }) => {
    const panel = await filters(canvasElement);
    await userEvent.click(panel.getByRole('checkbox', { name: 'Planning 0' }));
    const apply = panel.getByRole('button', { name: 'No papers match' });
    await expect(apply).toBeDisabled();
    apply.focus();
    await expect(apply).not.toHaveFocus();
    await userEvent.click(apply);
    await expect(args.onApply).not.toHaveBeenCalled();
  },
};

export const LargestText: Story = {
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    const previousSize = style.fontSize;
    style.fontSize = '150%';
    return () => { style.fontSize = previousSize; };
  },
  play: async ({ canvasElement }) => {
    const panel = await filters(canvasElement);
    const apply = panel.getByRole('button', { name: 'Show 1 paper' });
    apply.scrollIntoView({ block: 'nearest' });
    await waitFor(async () => {
      const { left, right, bottom } = apply.getBoundingClientRect();
      await expect(left).toBeGreaterThanOrEqual(0);
      await expect(right).toBeLessThanOrEqual(window.innerWidth);
      await expect(Math.round(bottom)).toBeLessThanOrEqual(window.innerHeight);
    });
  },
};
