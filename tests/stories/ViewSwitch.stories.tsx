import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, within } from 'storybook/test';
import { SplitView } from '../../src/ui/SplitView';
import { ViewSwitch } from '../../src/ui/ViewSwitch';

const meta = {
  title: 'ViewSwitch',
  component: ViewSwitch,
  args: { value: 'overview', onChange: fn() },
} satisfies Meta<typeof ViewSwitch>;

export default meta;
type Story = StoryObj<typeof meta>;

export const PhoneOverview: Story = {
  globals: { viewport: { value: 'phone' } },
  play: async ({ args, canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('tab', { name: 'Overview', selected: true }));
    await userEvent.click(canvas.getByRole('tab', { name: 'Paper', selected: false }));
    await expect(args.onChange.mock.calls).toEqual([['paper', { replace: true }]]);
  },
};

export const PhonePaper: Story = {
  args: { value: 'paper' },
  globals: { viewport: { value: 'phone' }, theme: 'light' },
  parameters: { largeText: true },
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const paper = canvas.getByRole('tab', { name: 'Paper', selected: true });
    await userEvent.tab();
    await expect(paper).toHaveFocus();
    await expect(paper).toHaveStyle({ fontSize: '22.5px' });
    await expect(paper.getBoundingClientRect().right).toBeLessThanOrEqual(canvasElement.clientWidth);
  },
};

export const WideOverview: Story = {
  globals: { viewport: { value: 'desktop' } },
  render: function Render({ value, onChange }) {
    const [view, setView] = useState(value);

    return (
      <SplitView
        active={view}
        list={<section aria-label="Reading list">Sample paper</section>}
        detail={<ViewSwitch value={view} onChange={(next, options) => { onChange(next, options); setView(next); }} />}
      />
    );
  },
  play: async ({ args, canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const list = canvas.getByRole('region', { name: 'Reading list' });
    await expect(list).toBeVisible();
    await userEvent.tab();
    await expect(canvas.getByRole('tab', { name: 'Overview', selected: true })).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    await expect(canvas.getByRole('tab', { name: 'Paper', selected: true })).toHaveFocus();
    await expect(list).not.toBeVisible();
    await expect(args.onChange.mock.calls).toEqual([['paper', { replace: true }]]);
    await userEvent.keyboard('{ArrowLeft}');
    await expect(canvas.getByRole('tab', { name: 'Overview', selected: true })).toHaveFocus();
    await expect(canvas.getByRole('region', { name: 'Reading list' })).toBeVisible();
    await userEvent.keyboard('{End}');
    await expect(canvas.getByRole('tab', { name: 'Paper', selected: true })).toHaveFocus();
    await userEvent.keyboard('{Home}');
    await expect(canvas.getByRole('tab', { name: 'Overview', selected: true })).toHaveFocus();
  },
};

export const WidePaper: Story = {
  args: { value: 'paper' },
  globals: { viewport: { value: 'desktop' } },
};
