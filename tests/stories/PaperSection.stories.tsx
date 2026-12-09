import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { INITIAL_VIEWPORTS } from 'storybook/viewport';
import { PaperSection } from '../../src/ui/PaperSection';

const paragraph = 'A small rover uses wheel slip to tell loose gravel from packed dirt. It slows when the wheels spin, then checks whether the ground has changed before it speeds up again.';
const answer = 'The rover checks how far it moves for each turn of its wheels.';

const meta = {
  title: 'PaperSection',
  component: PaperSection,
  args: { heading: 'Summary', children: <p>{paragraph}</p> },
} satisfies Meta<typeof PaperSection>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Reading: Story = {
  play: async ({ args, canvasElement }) => {
    const section = within(canvasElement).getByRole('region', { name: args.heading });
    const heading = within(section).getByRole('heading', { name: args.heading, level: 2 });
    await expect(heading).toHaveStyle({ textTransform: 'none', fontSize: '16px' });
    const prose = within(section).getByText(paragraph);
    await expect(prose).toHaveStyle({ fontSize: '18px' });
    await expect(prose.getBoundingClientRect().width).toBe(640);
  },
};

export const LargestReadingText: Story = {
  globals: { theme: 'light', viewport: { value: 'iphone12' } },
  parameters: { viewport: { options: { iphone12: INITIAL_VIEWPORTS.iphone12 } } },
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    const previousSize = style.fontSize;
    style.fontSize = '150%';
    return () => { style.fontSize = previousSize; };
  },
  play: async ({ canvasElement }) => {
    const prose = within(canvasElement).getByText(paragraph);
    await expect(prose).toHaveStyle({ fontSize: '25.5px' });
    await expect(prose.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth);
    await expect(prose.getBoundingClientRect().height).toBeGreaterThan(
      Number.parseFloat(getComputedStyle(prose).lineHeight),
    );
  },
};

export const Folded = {
  args: { heading: 'Ten questions', foldable: true, children: <p>{answer}</p> },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(answer)).not.toBeVisible();
  },
} satisfies Story;

export const Open: Story = {
  args: Folded.args,
  globals: { theme: 'light' },
  play: async ({ args, canvasElement, userEvent }) => {
    const section = within(canvasElement).getByRole('region', { name: args.heading });
    const summary = within(section).getByText(args.heading);
    await expect(summary).toHaveStyle({ textTransform: 'none' });
    await userEvent.click(summary);
    await expect(within(section).getByText(answer)).toBeVisible();
  },
};
