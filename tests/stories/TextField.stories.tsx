import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { TextField } from '../../src/ui/TextField';

const meta = {
  title: 'TextField',
  component: TextField,
  args: { label: 'List name', value: '', onChange: () => {} },
} satisfies Meta<typeof TextField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

export const Editing: Story = {
  render: function Editable(args) {
    const [value, setValue] = useState(args.value);
    return <TextField {...args} value={value} onChange={setValue} />;
  },
  play: async ({ canvasElement, userEvent }) => {
    const input = within(canvasElement).getByRole('textbox', { name: 'List name' });
    await userEvent.type(input, 'Sample reading list');
    await expect(input).toHaveValue('Sample reading list');
  },
};

export const Invalid: Story = {
  args: { label: 'Email address', value: 'sample', type: 'email', error: 'Enter an email address.' },
  globals: { theme: 'light' },
  play: async ({ canvasElement }) => {
    const input = within(canvasElement).getByRole('textbox', { name: 'Email address' });
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(input).toHaveAccessibleDescription('Enter an email address.');
  },
};

export const Disabled: Story = {
  args: { disabled: true, value: 'Sample reading list' },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('textbox', { name: 'List name' })).toBeDisabled();
  },
};
