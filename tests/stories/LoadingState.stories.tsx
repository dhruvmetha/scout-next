import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import styles from '../../src/ui/Feedback.module.css';
import { Split, Stack } from '../../src/ui/Layout';
import { LoadingState } from '../../src/ui/PageState';

const label = 'Loading reading list';
const regions = ['Reading list', 'Topics', 'Learning a stable grasp', 'End of list'];

function ReadingList({ loading }: { loading: boolean }) {
  const shape = loading ? styles.skeletonShape : undefined;
  const content = (
    <Stack gap="12">
      <header className={shape}>Reading list</header>
      <Split
        gap="16"
        first={<div className={shape}>Topics</div>}
        second={<article className={shape}>Learning a stable grasp</article>}
      />
      <footer className={shape}>End of list</footer>
    </Stack>
  );
  return loading ? <LoadingState label={label}>{content}</LoadingState> : content;
}

const meta = {
  title: 'LoadingState',
  component: ReadingList,
  args: { loading: true },
} satisfies Meta<typeof ReadingList>;

export default meta;
type Story = StoryObj<typeof meta>;

function occupiedRegions(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  return regions.map((text) => {
    const { x, y, width, height } = canvas.getByText(text).getBoundingClientRect();
    return { x, y, width, height };
  });
}

export const Loading: Story = {
  play: async ({ args, canvasElement, mount }) => {
    await mount(<ReadingList {...args} />);
    const canvas = within(canvasElement);
    const status = canvas.getByRole('status', { name: label });
    await expect(status).toBeVisible();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const [pulse] = status.getAnimations({ subtree: true });
      await expect(pulse?.effect?.getComputedTiming().duration).toBeGreaterThan(0);
    }
    await expect(canvas.queryByRole('article')).not.toBeInTheDocument();
    const loading = occupiedRegions(canvasElement);
    await mount(<ReadingList loading={false} />);
    await expect(occupiedRegions(canvasElement)).toEqual(loading);
    await mount(<ReadingList {...args} />);
  },
};

export const Loaded: Story = { args: { loading: false } };

export const ReducedMotion: Story = {
  parameters: { reducedMotion: true },
  play: async ({ canvasElement }) => {
    await expect(matchMedia('(prefers-reduced-motion: reduce)').matches, 'Enable reduced motion to run this interaction.').toBe(true);
    const status = within(canvasElement).getByRole('status', { name: label });
    const activePulse = status.getAnimations({ subtree: true }).some(
      ({ effect }) => Number(effect?.getComputedTiming().duration) > 0,
    );
    await expect(activePulse).toBe(false);
  },
};
