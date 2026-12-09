import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { INITIAL_VIEWPORTS } from 'storybook/viewport';
import { DirectoryRow } from '../../src/ui/DirectoryRow';

const meta = {
  title: 'DirectoryRow',
  component: DirectoryRow,
  args: { label: 'Reading list', destination: '#sample-list' },
  play: async ({ args, canvasElement, userEvent }) => {
    const link = within(canvasElement).getByRole('link', { name: args.label });
    await expect(link).toBeInstanceOf(HTMLAnchorElement);
    await expect(link.scrollWidth).toBeLessThanOrEqual(link.clientWidth);
    const destinations: string[] = [];
    const onNavigate = (event: MouseEvent) => {
      if (!event.defaultPrevented) destinations.push(link.getAttribute('href') ?? '');
      // Keep the story runner on its own page.
      event.preventDefault();
    };
    canvasElement.addEventListener('click', onNavigate);
    try {
      await userEvent.tab();
      await expect(link).toHaveFocus();
      await userEvent.keyboard('{Enter}');
      await expect(destinations).toEqual([args.destination]);
    } finally {
      canvasElement.removeEventListener('click', onNavigate);
      link.blur();
    }
  },
} satisfies Meta<typeof DirectoryRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ListRow: Story = {};

export const GroupRow: Story = {
  args: {
    label: 'Field robots for mountain rescue and off-road navigation',
    destination: '#sample-group',
  },
  globals: { theme: 'light', viewport: { value: 'iphone12' } },
  parameters: { viewport: { options: { iphone12: INITIAL_VIEWPORTS.iphone12 } } },
};
