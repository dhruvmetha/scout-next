import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { INITIAL_VIEWPORTS } from 'storybook/viewport';
import { Disclosure } from '../../src/ui/Disclosure';
import { Stack } from '../../src/ui/Layout';

const label = 'Questions about how the gripper handles unfamiliar objects on uneven ground';
const answer = 'It adjusts its grip when the object slips.';
const meta = {
  title: 'Disclosure',
  component: Disclosure,
  args: { label, children: <div>{answer}</div> },
  decorators: [(Story) => <Stack gap="12"><Story /></Stack>],
} satisfies Meta<typeof Disclosure>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Folded: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(answer)).not.toBeVisible();
  },
};

export const Open: Story = {
  globals: { theme: 'light', viewport: { value: 'iphone12', isRotated: false } },
  parameters: { viewport: { options: { iphone12: INITIAL_VIEWPORTS.iphone12 } } },
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    const previous = style.fontSize;
    style.fontSize = '150%';
    return () => { style.fontSize = previous; };
  },
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByText(label));
    await expect(canvas.getByText(answer)).toBeVisible();
  },
};
