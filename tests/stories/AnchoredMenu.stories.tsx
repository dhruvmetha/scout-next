import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor, within } from 'storybook/test';
import { AnchoredMenu } from '../../src/ui/AnchoredMenu';
import { Button } from '../../src/ui/Button';
import { Split } from '../../src/ui/Layout';

const meta = {
  title: 'AnchoredMenu',
  component: AnchoredMenu,
  parameters: {
    layout: 'fullscreen',
    viewport: { options: { phone: { name: 'Phone', styles: { width: '390px', height: '320px' } } } },
  },
  args: {
    trigger: <Button variant="secondary">Sort</Button>,
    items: [
      { id: 'best', label: 'Best', checked: true },
      { id: 'new', label: 'Recently added', checked: false, disabled: true },
      { id: 'latest', label: 'Latest', checked: false },
    ],
    onSelect: fn(),
  },
} satisfies Meta<typeof AnchoredMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {
  play: async ({ canvasElement, userEvent, args }) => {
    const trigger = within(canvasElement).getByRole('button', { name: 'Sort' });
    const page = within(canvasElement.ownerDocument.body);
    await expect(page.queryByRole('menu')).toBeNull();
    await userEvent.tab();
    await userEvent.keyboard('{Enter}');
    const best = await page.findByRole('menuitemcheckbox', { name: 'Best' });
    await expect(best).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    await expect(page.getByRole('menuitemcheckbox', { name: 'Latest' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(args.onSelect.mock.calls).toEqual([['latest']]);
    await waitFor(async () => { await expect(trigger).toHaveFocus(); });
  },
};

export const NearViewportEdge: Story = {
  args: { open: true },
  globals: { viewport: { value: 'phone' } },
  render: (args) => <div dir="rtl"><AnchoredMenu {...args} /></div>,
  play: async ({ canvasElement }) => {
    const menu = await within(canvasElement.ownerDocument.body).findByRole('menu');
    const trigger = within(canvasElement).getByRole('button', { name: 'Sort', hidden: true });
    await waitFor(async () => {
      const bounds = menu.getBoundingClientRect();
      const opener = trigger.getBoundingClientRect();
      await expect(bounds.left).toBeLessThan(opener.right);
      await expect(bounds.right).toBeGreaterThan(opener.left);
      await expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);
      await expect(bounds.top).toBeGreaterThanOrEqual(opener.bottom);
    });
  },
};

export const CheckedItem: Story = {
  args: {
    open: true,
    items: [
      { id: 'best', label: 'Best', checked: false },
      { id: 'latest', label: 'Latest', checked: true },
    ],
  },
  play: async ({ canvasElement }) => {
    const latest = await within(canvasElement.ownerDocument.body).findByRole('menuitemcheckbox', { name: 'Latest', checked: true });
    await expect(latest).toHaveFocus();
  },
};

export const TabCloses: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const trigger = within(canvasElement).getByRole('button', { name: 'Sort' });
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.tab();
    await userEvent.keyboard('{Enter}');
    await page.findByRole('menu');
    await userEvent.tab();
    await waitFor(async () => { await expect(trigger).toHaveFocus(); });
    await expect(page.queryByRole('menu')).toBeNull();
  },
};

export const DisabledItem: Story = {
  args: { open: true },
  play: async ({ canvasElement, userEvent, args }) => {
    const unavailable = await within(canvasElement.ownerDocument.body)
      .findByRole('menuitemcheckbox', { name: 'Recently added' });
    await expect(unavailable).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(unavailable);
    await expect(args.onSelect).not.toHaveBeenCalled();
  },
};

export const LongMenu: Story = {
  globals: { viewport: { value: 'phone' } },
  args: {
    open: true,
    items: Array.from({ length: 12 }, (_, index) => {
      const number = String(index + 1);
      return { id: `list-${number}`, label: `List ${number}` };
    }),
  },
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const first = await page.findByRole('menuitem', { name: 'List 1' });
    first.focus();
    await userEvent.keyboard('{End}');
    const last = page.getByRole('menuitem', { name: 'List 12' });
    await waitFor(async () => {
      await expect(last).toHaveFocus();
      await expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
    });
  },
};

export const LightDaily: Story = {
  globals: { theme: 'dark' },
  render: (args) => (
    <section aria-label="Daily" data-theme="light">
      <Split gap="0"
        first={<div dir="rtl"><AnchoredMenu {...args} /></div>}
        second={<section aria-label="Overview"><p>Overview</p><Button variant="secondary">Open paper</Button></section>}
      />
    </section>
  ),
  play: async ({ canvasElement, userEvent, args }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    const trigger = canvas.getByRole('button', { name: 'Sort' });
    const neighbor = canvas.getByRole('button', { name: 'Open paper' });
    await userEvent.tab();
    await userEvent.keyboard('{Enter}');
    const menu = await page.findByRole('menu');
    await expect(menu).toHaveStyle({ backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(15, 20, 25)' });
    const best = page.getByRole('menuitemcheckbox', { name: 'Best' });
    await expect(best).toHaveStyle({ outlineColor: 'rgb(11, 107, 176)', outlineStyle: 'solid' });
    await userEvent.keyboard('{Escape}');
    await waitFor(async () => { await expect(trigger).toHaveFocus(); });
    await expect(page.queryByRole('menu')).toBeNull();

    await userEvent.keyboard('{Enter}');
    const item = await page.findByRole('menuitemcheckbox', { name: 'Best' });
    await waitFor(async () => {
      const pane = neighbor.getBoundingClientRect();
      const row = item.getBoundingClientRect();
      const x = Math.max(pane.left, row.left) + 1;
      const y = Math.max(pane.top, row.top) + 1;
      await expect(x).toBeLessThan(Math.min(pane.right, row.right));
      await expect(y).toBeLessThan(Math.min(pane.bottom, row.bottom));
      await expect(item.contains(canvasElement.ownerDocument.elementFromPoint(x, y))).toBe(true);
    });
    await userEvent.click(item);
    await expect(args.onSelect.mock.calls).toEqual([['best']]);
    await waitFor(async () => { await expect(trigger).toHaveFocus(); });
    await userEvent.keyboard('{Enter}');
  },
};
