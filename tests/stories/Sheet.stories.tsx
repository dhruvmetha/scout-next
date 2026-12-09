import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor, within } from 'storybook/test';
import { Button } from '../../src/ui/Button';
import { Sheet } from '../../src/ui/Sheet';
import { TextField } from '../../src/ui/TextField';
import { Stack } from '../../src/ui/Layout';

const meta = {
  title: 'Sheet',
  component: Sheet,
  parameters: {
    layout: 'fullscreen',
    viewport: {
      options: {
        phone: { name: 'Phone', styles: { width: '390px', height: '640px' } },
        shortPhone: { name: 'Short phone', styles: { width: '390px', height: '240px' } },
        wide: { name: 'Wide', styles: { width: '1180px', height: '820px' } },
      },
    },
  },
  globals: { viewport: { value: 'phone' } },
  args: {
    trigger: <Button variant="secondary">Open sheet</Button>,
    title: 'Save to a list',
    open: true,
    onOpenChange: fn(),
    children: <Button variant="primary" onClick={fn()}>Reading list</Button>,
  },
  render: function ControlledSheet(args) {
    const [open, setOpen] = useState(args.open);
    return <Sheet {...args} open={open} onOpenChange={(next) => { setOpen(next); args.onOpenChange(next); }} />;
  },
} satisfies Meta<typeof Sheet>;

export default meta;
type Story = StoryObj<typeof meta>;

const submit = fn();

function PasswordForm() {
  const [password, setPassword] = useState('');
  return (
    <form onSubmit={(event) => { event.preventDefault(); submit(password); }}>
      <Stack gap="16">
        <TextField label="Password" type="password" value={password} onChange={setPassword} />
        <Button variant="primary" type="submit">Unlock notes</Button>
      </Stack>
    </form>
  );
}

const formArgs = { title: 'Unlock notes', children: <PasswordForm /> };

export const PhoneChoice: Story = {
  play: async ({ canvasElement, userEvent, args }) => {
    const doc = canvasElement.ownerDocument;
    const page = within(doc.body);
    const sheet = await page.findByRole('dialog', { name: 'Save to a list' });
    await waitFor(async () => {
      await expect(sheet.getBoundingClientRect().bottom).toBe(window.innerHeight);
    });
    const outside = doc.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
    if (!outside) throw new Error('The sheet must leave room for an outside tap');
    await userEvent.click(outside);
    await expect(args.onOpenChange.mock.calls).toEqual([[false]]);
    const trigger = within(canvasElement).getByRole('button', { name: 'Open sheet' });
    await waitFor(async () => { await expect(trigger).toHaveFocus(); });
    await userEvent.click(trigger);
  },
};

export const PhoneForm: Story = {
  args: formArgs,
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'Unlock notes' });
    const form = within(sheet);
    const password = form.getByLabelText('Password');
    await expect(password).toHaveAttribute('type', 'password');
    await expect(password).toHaveFocus();
    await userEvent.tab();
    await expect(form.getByRole('button', { name: 'Unlock notes' })).toHaveFocus();
    await userEvent.tab();
    await expect(password).toHaveFocus();
  },
};

export const WideAnchoredForm: Story = {
  args: formArgs,
  globals: { viewport: { value: 'wide' } },
  play: async ({ canvasElement }) => {
    const form = await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'Unlock notes' });
    const trigger = within(canvasElement).getByRole('button', { name: 'Open sheet' });
    await waitFor(async () => {
      const panel = form.getBoundingClientRect();
      const opener = trigger.getBoundingClientRect();
      await expect(panel.top).toBeGreaterThanOrEqual(opener.bottom);
      await expect(panel.top - opener.bottom).toBeLessThanOrEqual(8);
      await expect(panel.left).toBeLessThan(opener.right);
      await expect(panel.bottom).toBeLessThan(window.innerHeight);
    });
  },
};

export const LightForm: Story = {
  args: formArgs,
  globals: { theme: 'light' },
  play: async ({ canvasElement }) => {
    const sheet = await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'Unlock notes' });
    await expect(sheet).toHaveStyle({ backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(15, 20, 25)' });
  },
};

export const LargestText: Story = {
  args: formArgs,
  globals: { viewport: { value: 'shortPhone' } },
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    style.fontSize = '150%';
    style.setProperty('--safe-area-bottom', '34px');
    return () => {
      style.removeProperty('font-size');
      style.removeProperty('--safe-area-bottom');
    };
  },
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'Unlock notes' });
    const form = within(sheet);
    const password = form.getByLabelText('Password');
    await userEvent.type(password, 'fixture');
    await userEvent.tab();
    const action = form.getByRole('button', { name: 'Unlock notes' });
    await expect(action).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(submit.mock.calls).toEqual([['fixture']]);
    sheet.scrollTop = sheet.scrollHeight;
    await waitFor(async () => {
      await expect(action.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight - 34);
    });
  },
};
