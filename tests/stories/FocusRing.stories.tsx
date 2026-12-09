import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { Button } from '../../src/ui/Button';

const label = 'Open sample';
const meta = {
  title: 'Focus ring',
  render: () => <Button variant="secondary">{label}</Button>,
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Resting: Story = {
  play: async ({ canvasElement, globals }) => {
    const button = within(canvasElement).getByRole('button', { name: label });
    const theme: unknown = globals.theme;
    await expect(button.ownerDocument.documentElement.dataset.theme).toBe(theme);
    await expect(button).not.toHaveFocus();
  },
};

export const KeyboardFocused: Story = {
  name: 'Keyboard focused',
  globals: { theme: 'light' },
  loaders: [async ({ canvasElement }) => {
    await expect(canvasElement.ownerDocument.documentElement).not.toHaveAttribute('data-theme');
  }],
  play: async ({ canvasElement, userEvent }) => {
    const button = within(canvasElement).getByRole('button', { name: label });
    await userEvent.tab();
    await expect(button).toHaveFocus();

    const root = button.ownerDocument.documentElement;
    const ring = getComputedStyle(root).getPropertyValue('--color-focus-ring');
    await expect(button).toHaveStyle({
      outlineColor: ring,
      outlineStyle: 'solid',
      outlineWidth: '2px',
      outlineOffset: '2px',
    });
    await expect(root).toHaveAttribute('data-theme', 'light');
  },
};
