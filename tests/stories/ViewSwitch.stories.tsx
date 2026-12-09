import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, within } from 'storybook/test';
import { ViewSwitch } from '../../src/ui/ViewSwitch';
import { SplitView } from '../../src/ui/SplitView';

const meta = {
  title: 'ViewSwitch',
  component: ViewSwitch,
  args: { value: 'overview', onChange: fn() },
  parameters: {
    viewport: {
      options: {
        phone: { name: 'Phone', styles: { width: '390px', height: '844px' } },
        wide: { name: 'Wide', styles: { width: '1440px', height: '900px' } },
      },
    },
  },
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
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    const previousSize = style.fontSize;
    style.fontSize = '150%';
    return () => { style.fontSize = previousSize; };
  },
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
  globals: { viewport: { value: 'wide' } },
  render: function Render({ value, onChange }) {
    const [view, setView] = useState(value);

    return (
      <SplitView
        active={view}
        list={<input aria-label="Find in reading list" />}
        detail={(
          <>
            <ViewSwitch value={view} onChange={(next, options) => { onChange(next, options); setView(next); }} />
            <div role="tabpanel" aria-label="Overview" hidden={view !== 'overview'}>
              <textarea aria-label="Sample summary" readOnly rows={2} defaultValue={'Summary\nAbstract\nFigures\nRelevance'} />
            </div>
            <div role="tabpanel" aria-label="Paper" hidden={view !== 'paper'}>
              <input aria-label="Paper page" type="number" min={1} defaultValue={1} />
            </div>
          </>
        )}
      />
    );
  },
  play: async ({ args, canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const list = canvas.getByRole('textbox', { name: 'Find in reading list' });
    const summary = canvas.getByRole('textbox', { name: 'Sample summary' });
    await userEvent.type(list, 'sample');
    summary.scrollTop = summary.scrollHeight;
    const scroll = summary.scrollTop;
    await expect(scroll).toBeGreaterThan(0);

    await userEvent.tab();
    await expect(canvas.getByRole('tab', { name: 'Overview', selected: true })).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    const paper = canvas.getByRole('tab', { name: 'Paper', selected: true });
    await expect(paper).toHaveFocus();
    await expect(args.onChange.mock.calls).toEqual([['paper', { replace: true }]]);
    await expect(list).not.toBeVisible();
    await expect(summary).not.toBeVisible();

    await userEvent.tab();
    const page = canvas.getByRole('spinbutton', { name: 'Paper page' });
    await expect(page).toHaveFocus();
    await userEvent.clear(page);
    await userEvent.type(page, '2');
    await expect(page).toHaveValue(2);

    await userEvent.tab({ shift: true });
    await userEvent.keyboard('{ArrowLeft}');
    await expect(canvas.getByRole('tab', { name: 'Overview', selected: true })).toHaveFocus();
    await expect(summary.scrollTop).toBe(scroll);
    await expect(list).toHaveValue('sample');
    await expect(page).not.toBeVisible();

    await userEvent.keyboard('{End}');
    await expect(page).toBeVisible();
    await expect(page).toHaveValue(2);
    await userEvent.keyboard('{Home}');
    await expect(canvas.getByRole('tab', { name: 'Overview', selected: true })).toHaveFocus();
  },
};

export const WidePaper: Story = {
  args: { value: 'paper' },
  globals: { viewport: { value: 'wide' } },
};
