import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, within } from 'storybook/test';
import { INITIAL_VIEWPORTS } from 'storybook/viewport';
import { Button } from '../../src/ui/Button';

const primaryLabel = 'Save sample';
const meta = {
  title: 'Button',
  component: Button,
  args: { variant: 'primary', children: primaryLabel, onClick: fn() },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {
  play: async ({ canvasElement }) => {
    const button = within(canvasElement).getByRole('button', { name: primaryLabel });
    const computed = getComputedStyle(button);
    await expect(button).toHaveStyle({
      backgroundColor: computed.getPropertyValue('--color-accent'),
      color: computed.getPropertyValue('--color-text-on-accent'),
    });
  },
};

export const Secondary = {
  args: { variant: 'secondary', children: 'Back' },
} satisfies Story;

export const Quiet: Story = {
  args: { variant: 'quiet', children: 'Skip' },
};

export const Danger: Story = {
  args: { variant: 'danger', children: 'Delete sample' },
  globals: { theme: 'light' },
};

export const KeyboardFocused: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const button = within(canvasElement).getByRole('button', { name: primaryLabel });
    await userEvent.tab();
    await expect(button).toHaveFocus();
    await expect(button).toHaveStyle({
      outlineColor: getComputedStyle(button).getPropertyValue('--color-focus-ring'),
      outlineStyle: 'solid',
    });
  },
};

export const Hovered: Story = {
  args: Secondary.args,
  play: async ({ canvasElement }) => {
    if (import.meta.env.MODE !== 'test' || !matchMedia('(hover: hover)').matches) return;

    const { page } = await import('vitest/browser');
    const button = within(canvasElement).getByRole('button', { name: Secondary.args.children });
    await page.elementLocator(button).hover();
    await expect(button).toHaveStyle({
      backgroundColor: getComputedStyle(button).getPropertyValue('--color-bg-raised'),
    });
  },
};

export const Pressed: Story = {
  args: { variant: 'quiet', children: 'Show sample notes', 'aria-pressed': true },
  play: async ({ canvasElement }) => {
    const button = within(canvasElement).getByRole('button', { name: 'Show sample notes', pressed: true });
    await expect(button).toHaveStyle({
      backgroundColor: getComputedStyle(button).getPropertyValue('--color-bg-raised'),
    });
  },
};

export const Disabled: Story = {
  args: { disabled: true },
  play: async ({ args, canvasElement, userEvent }) => {
    const button = within(canvasElement).getByRole('button', { name: primaryLabel });
    await expect(button).toBeDisabled();
    await userEvent.click(button);
    await expect(args.onClick).not.toHaveBeenCalled();
  },
};

const longLabel = 'Save this sample paper to the reading list for tomorrow’s discussion';

export const LongLabel: Story = {
  args: { children: longLabel },
  globals: { viewport: { value: 'iphone12', isRotated: false } },
  parameters: { viewport: { options: { iphone12: INITIAL_VIEWPORTS.iphone12 } } },
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    const previousSize = style.fontSize;
    style.fontSize = '150%';
    return () => { style.fontSize = previousSize; };
  },
  play: async ({ args, canvasElement, userEvent }) => {
    const button = within(canvasElement).getByRole('button', { name: longLabel });
    await expect(button).toHaveStyle({ fontSize: '22.5px' });
    await expect(button.getBoundingClientRect().right)
      .toBeLessThanOrEqual(button.ownerDocument.documentElement.clientWidth);
    await expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
    await userEvent.click(button);
    await expect(args.onClick).toHaveBeenCalledTimes(1);
  },
};
