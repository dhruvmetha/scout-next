import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, spyOn, within } from 'storybook/test';
import { SplitView } from '../../src/ui/SplitView';

const meta = {
  title: 'SplitView',
  component: SplitView,
  args: {
    active: 'overview',
    list: <section aria-label="Reading list"><button type="button">Open sample paper</button></section>,
    detail: <section aria-label="Paper detail"><button type="button">Read summary</button></section>,
  },
  decorators: [(Story) => <><Story /><button type="button">After panes</button></>],
  parameters: {
    viewport: {
      options: {
        belowSplit: { name: '819 px', styles: { width: '819px', height: '1180px' } },
        iPad: { name: 'iPad portrait', styles: { width: '820px', height: '1180px' } },
        iPadLandscape: { name: 'iPad landscape', styles: { width: '1180px', height: '820px' } },
        sidewaysPhone: { name: 'Sideways phone', styles: { width: '844px', height: '390px' } },
        wide: { name: 'Wide', styles: { width: '1440px', height: '900px' } },
      },
    },
  },
  beforeEach: () => {
    if (matchMedia('(pointer: coarse) and (hover: none)').matches) return;

    // The desktop runner supplies the viewport while the fixture supplies touch input.
    const match = window.matchMedia.bind(window);
    const touch = spyOn(window, 'matchMedia').mockImplementation((query) =>
      match(query.replace('(pointer: coarse) and (hover: none) and ', '')),
    );
    return () => { touch.mockRestore(); };
  },
} satisfies Meta<typeof SplitView>;

export default meta;
type Story = StoryObj<typeof meta>;

const onePane: Story['play'] = async ({ args, canvasElement, userEvent }) => {
  const canvas = within(canvasElement);
  const listOnly = args.active === 'list';
  const pane = canvas.getByRole('region', { name: listOnly ? 'Reading list' : 'Paper detail' });
  await expect(canvas.queryByRole('region', { name: listOnly ? 'Paper detail' : 'Reading list' })).toBeNull();
  await expect(pane.getBoundingClientRect().width).toBe(canvasElement.clientWidth);
  await userEvent.tab();
  await expect(canvas.getByRole('button', { name: listOnly ? 'Open sample paper' : 'Read summary' })).toHaveFocus();
  await userEvent.tab();
  await expect(canvas.getByRole('button', { name: 'After panes' })).toHaveFocus();
};

const twoPanes: Story['play'] = async ({ canvasElement, userEvent }) => {
  const canvas = within(canvasElement);
  const list = canvas.getByRole('region', { name: 'Reading list' }).getBoundingClientRect();
  const detail = canvas.getByRole('region', { name: 'Paper detail' }).getBoundingClientRect();
  await expect(detail.left).toBeGreaterThan(list.right);
  await expect(detail.top).toBe(list.top);
  await userEvent.tab();
  await expect(canvas.getByRole('button', { name: 'Open sample paper' })).toHaveFocus();
  await userEvent.tab();
  await expect(canvas.getByRole('button', { name: 'Read summary' })).toHaveFocus();
};

export const ListOnly: Story = {
  args: { active: 'list' },
  globals: { viewport: { value: 'wide' } },
  play: onePane,
};

export const NarrowDetail: Story = {
  globals: { viewport: { value: 'belowSplit' } },
  play: onePane,
};

export const IPadPortrait: Story = {
  globals: { viewport: { value: 'iPad' } },
  play: twoPanes,
};

export const IPadLandscape: Story = {
  globals: { viewport: { value: 'iPadLandscape' } },
  play: twoPanes,
};

export const SidewaysPhone: Story = {
  globals: { viewport: { value: 'sidewaysPhone' } },
  play: onePane,
};

export const WidePaper: Story = {
  args: { active: 'paper' },
  globals: { viewport: { value: 'wide' } },
  play: onePane,
};
