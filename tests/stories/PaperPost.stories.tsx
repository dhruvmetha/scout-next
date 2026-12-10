import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor, within } from 'storybook/test';
import { PaperPost } from '../../src/ui/PaperPost';
// Inline the fixture so headless WebKit can play it without a writable media cache.
import clip from './fixtures/media/demo.mp4?inline';
import thumbnail from './fixtures/media/figure-thumb.webp';
import fullSize from './fixtures/media/figure.webp';
import index from './fixtures/media/index.json';
import poster from './fixtures/media/poster.webp';

const paperId = 'sample-pipeline';
const entry = index.papers[paperId];
const onOverview = fn();

const meta = {
  title: 'PaperPost',
  component: PaperPost,
  args: {
    paperId,
    takeaway: 'A robot plans around movable obstacles.',
    title: 'Path planning through a blocked test arena',
    authors: 'Mira Sample, Tom Example',
    overviewHref: '#paper/sample-pipeline',
    actions: { isUpload: false, saved: false, read: false, savePending: false, onPass: fn(), onSave: fn(), onMarkRead: fn() },
  },
  parameters: {
    layout: 'fullscreen',
    viewport: {
      options: {
        phone: { name: 'Phone', styles: { width: '390px', height: '844px' } },
        tablet: { name: 'Tablet', styles: { width: '820px', height: '1180px' } },
        landscape: { name: 'Landscape tablet', styles: { width: '1180px', height: '820px' } },
        desktop: { name: 'Desktop', styles: { width: '1440px', height: '900px' } },
      },
    },
  },
  globals: { viewport: { value: 'phone' } },
  beforeEach: ({ canvasElement }) => {
    onOverview.mockClear();
    const captureNavigation = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || event.defaultPrevented) return;
      const destination = event.target.closest('a')?.getAttribute('href');
      if (!destination) return;
      // Keep the story open while recording the browser's navigation target.
      event.preventDefault();
      onOverview(destination);
    };
    canvasElement.addEventListener('click', captureNavigation);
    return () => { canvasElement.removeEventListener('click', captureNavigation); };
  },
} satisfies Meta<typeof PaperPost>;

export default meta;
type Story = StoryObj<typeof meta>;

function hitCenter(element: HTMLElement): Element {
  element.scrollIntoView({ block: 'center' });
  const { x, y, width, height } = element.getBoundingClientRect();
  const hit = element.ownerDocument.elementFromPoint(x + width / 2, y + height / 2);
  if (!hit) throw new Error('The control is outside the viewport');
  return hit;
}

export const TextOnly: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const { takeaway, title, authors } = meta.args;
    const canvas = within(canvasElement);
    const link = canvas.getByRole('link');
    await expect(link).toHaveAccessibleName(`${takeaway} ${title} ${authors}`);
    await expect(link).toHaveAttribute('href', '#paper/sample-pipeline');
    await expect(canvas.queryByRole('img')).not.toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: /^read$/i })).not.toBeInTheDocument();

    await userEvent.click(hitCenter(canvas.getByText(authors)));
    await expect(onOverview.mock.calls).toEqual([['#paper/sample-pipeline']]);

    const { right, bottom } = canvas.getByRole('article').getBoundingClientRect();
    const blank = canvasElement.ownerDocument.elementFromPoint(right - 4, bottom - 4);
    await expect(blank?.closest('a')).toBe(link);
    if (blank) await userEvent.click(blank);
    await expect(onOverview.mock.calls).toEqual([['#paper/sample-pipeline'], ['#paper/sample-pipeline']]);
    link.blur();
  },
};

const markedText = '<example> & maze';

export const Highlighted: Story = {
  args: { title: <>Planning in a <mark>{markedText}</mark></> },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const heading = canvas.getByRole('heading', { name: `Planning in a ${markedText}` });
    await expect(heading).toBeVisible();
    const mark = canvas.getByRole('mark');
    await expect(mark).toHaveTextContent(markedText);
    await expect(mark).toHaveStyle({ color: getComputedStyle(heading).color });
  },
};

export const FollowedAuthor: Story = {
  args: { authors: <><strong>Mira Sample</strong>, Tom Example</> },
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const author = canvas.getByRole('strong');
    await expect(author).toHaveTextContent('Mira Sample');
    await expect(author).toHaveStyle({ color: getComputedStyle(canvas.getByRole('heading')).color });
    await userEvent.click(hitCenter(author));
    await expect(onOverview.mock.calls).toEqual([['#paper/sample-pipeline']]);
    canvas.getByRole('link').blur();
  },
};

export const New: Story = {
  args: { isNew: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(within(canvas.getByRole('link')).getByText('New')).toBeVisible();
  },
};

export const MissingTakeaway: Story = {
  args: { takeaway: ' ' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const heading = canvas.getByRole('heading', { name: meta.args.title });
    await expect(heading).toHaveStyle({ fontWeight: '650' });
    await expect(canvas.getAllByText(meta.args.title)).toEqual([heading]);
  },
};

export const MainFigure: Story = {
  args: { media: { figure: { ...entry.figure, src: fullSize }, previewUrl: thumbnail } },
  globals: { viewport: { value: 'tablet' } },
  play: async ({ canvasElement, userEvent }) => {
    const { takeaway, title, authors } = meta.args;
    const canvas = within(canvasElement);
    const open = canvas.getByRole('button', { name: 'Open figure 1' });
    const ordered = [canvas.getByText(takeaway), canvas.getByText(title), canvas.getByText(authors),
      open, canvas.getByRole('group', { name: 'Paper actions' })];
    for (const [i, element] of ordered.entries()) {
      const next = ordered[i + 1];
      if (next) await expect(element.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }

    await userEvent.click(hitCenter(open));
    const body = within(canvasElement.ownerDocument.body);
    const dialog = await body.findByRole('dialog', { name: 'Figure 1' });
    await expect(body.getAllByRole('dialog')).toHaveLength(1);
    await expect(within(dialog).getByRole('img')).toHaveAttribute('src', fullSize);
    await expect(onOverview).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('dialog')).not.toBeInTheDocument());
    open.blur();
  },
};

export const VideoPoster = {
  args: { media: { video: { ...entry.video, kind: 'file', src: clip }, previewUrl: poster } },
  globals: { viewport: { value: 'landscape' } },
} satisfies Story;

export const VideoPlaying: Story = {
  args: VideoPoster.args,
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const play = canvas.getByRole('button', { name: 'Play video' });
    await userEvent.click(hitCenter(play));
    const video = canvas.getByLabelText<HTMLVideoElement>('Video player');
    await expect(canvas.getAllByLabelText('Video player')).toHaveLength(1);
    await expect(video.autoplay).toBe(true);
    // Storybook's synthetic click does not grant WebKit native autoplay activation.
    await video.play();
    await waitFor(() => expect(video.currentTime).toBeGreaterThan(0));
    video.pause();
    video.currentTime = 0;
    await waitFor(() => expect(video.seeking).toBe(false));
    await expect(onOverview).not.toHaveBeenCalled();
  },
};

export const LongText = {
  args: {
    takeaway: 'A small field robot maps blocked paths and plans a return to the same charging station when the arena layout changes.',
    title: 'Testing long-horizon path planning with a wheeled robot in unfamiliar arenas with movable gates and obstacles',
    authors: 'Mira Sample, Tom Example, Alejandra Mock, Sam Placeholder, Wei Demo, and Leila Fictitious',
  },
  globals: { theme: 'light', viewport: { value: 'desktop' } },
} satisfies Story;

export const EnlargedText: Story = {
  args: { ...LongText.args, ...VideoPoster.args },
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    const previousSize = style.fontSize;
    style.fontSize = '150%';
    return () => { style.fontSize = previousSize; };
  },
  play: async ({ args, canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const link = canvas.getByRole('link');
    const save = canvas.getByRole('button', { name: 'Save' });
    const { clientWidth, scrollWidth } = canvasElement.ownerDocument.documentElement;
    await expect(scrollWidth).toBe(clientWidth);
    await expect(canvas.getByText(LongText.args.takeaway)).toHaveStyle({ fontSize: '25.5px' });

    await userEvent.tab();
    await expect(link).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(onOverview.mock.calls).toEqual([['#paper/sample-pipeline']]);
    onOverview.mockClear();
    for (const name of ['Play video', 'Pass', 'Save', 'Mark read']) {
      await userEvent.tab();
      await expect(canvas.getByRole('button', { name })).toHaveFocus();
    }

    await userEvent.click(hitCenter(save));
    await expect(args.actions.onSave).toHaveBeenCalledTimes(1);
    await expect(args.actions.onSave).toHaveBeenCalledWith('sample-pipeline');
    await expect(args.actions.onPass).not.toHaveBeenCalled();
    await expect(args.actions.onMarkRead).not.toHaveBeenCalled();
    await expect(onOverview).not.toHaveBeenCalled();
    save.blur();
  },
};

export const PendingSave: Story = {
  args: { actions: { ...meta.args.actions, savePending: true } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('button', { name: 'Save', busy: true })).toBeDisabled();
  },
};

export const Upload: Story = {
  args: { actions: { ...meta.args.actions, isUpload: true } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('button', { name: 'Pass' })).toBeDisabled();
  },
};
