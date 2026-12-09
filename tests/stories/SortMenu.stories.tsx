import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor, within } from 'storybook/test';
import { SortMenu } from '../../src/ui/SortMenu';

const meta = {
  title: 'SortMenu',
  component: SortMenu,
  args: { value: 'best', onChange: fn() },
} satisfies Meta<typeof SortMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Best: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('button', { name: 'Sort: Best' })).toHaveTextContent('Best');
  },
};

export const Latest: Story = {
  args: { value: 'latest' },
  play: async ({ canvasElement, userEvent, args }) => {
    const trigger = within(canvasElement).getByRole('button', { name: 'Sort: Latest' });
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(trigger);
    const latest = await page.findByRole('menuitemcheckbox', { name: 'Latest', checked: true });
    await waitFor(async () => { await expect(latest).toHaveFocus(); });
    await userEvent.keyboard('{ArrowDown}{Enter}');
    await expect(args.onChange.mock.calls).toEqual([['new']]);
    await expect(page.queryByRole('menu')).toBeNull();
    await waitFor(async () => { await expect(trigger).toHaveFocus(); });
  },
};

export const RecentlyAdded: Story = {
  args: { value: 'new' },
  render: (args) => <section aria-label="Daily" data-theme="light"><SortMenu {...args} /></section>,
  play: async ({ canvasElement, userEvent, args }) => {
    const trigger = within(canvasElement).getByRole('button', { name: 'Sort: Recently added' });
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.tab();
    await userEvent.keyboard('{Enter}');
    const menu = await page.findByRole('menu');
    const checked = within(menu).getByRole('menuitemcheckbox', { name: 'Recently added', checked: true });
    await waitFor(async () => { await expect(checked).toHaveFocus(); });
    await expect(menu).toHaveStyle({ backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(15, 20, 25)' });
    await expect(checked).toHaveStyle({ outlineColor: 'rgb(11, 107, 176)', outlineStyle: 'solid' });
    await userEvent.keyboard('{Escape}');
    await expect(args.onChange).not.toHaveBeenCalled();
    await expect(page.queryByRole('menu')).toBeNull();
    await waitFor(async () => { await expect(trigger).toHaveFocus(); });
    await userEvent.keyboard('{Enter}');
    await waitFor(async () => {
      await expect(page.getByRole('menuitemcheckbox', { name: 'Recently added', checked: true })).toHaveFocus();
    });
  },
};
