import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, spyOn, waitFor, within } from 'storybook/test';
import { PaperMedia } from '../../src/ui/PaperMedia';
import index from './fixtures/media/index.json';
import invalidImage from './fixtures/media/index.json?url';

const assets = `${import.meta.env.BASE_URL}fixtures/media/`;
const clip = `${assets}demo.webm`;
const fullSize = `${assets}figure.webp`;
const thumbnail = `${assets}figure-thumb.webp`;
const poster = `${assets}poster.webp`;

const entry = index.papers['sample-pipeline'];
const figure = { ...entry.figure, src: fullSize };
const file = { ...entry.video, kind: 'file', src: clip } as const;
const youtube = { ...index.papers['sample-demo'].video, kind: 'youtube' } as const;
const detail = { src: figure.src, n: figure.n, caption: figure.caption };

const meta = {
  title: 'PaperMedia',
  component: PaperMedia,
  parameters: {
    layout: 'fullscreen',
    viewport: {
      options: {
        phone: { name: 'Phone', styles: { width: '390px', height: '844px' } },
        desktop: { name: 'Desktop', styles: { width: '1440px', height: '900px' } },
      },
    },
  },
  globals: { viewport: { value: 'phone' } },
  beforeEach: ({ args, canvasElement }) => {
    performance.clearResourceTimings();
    if (args.video?.kind !== 'youtube') return;

    // srcdoc takes precedence so the catalogue can keep the destination without contacting YouTube.
    const document: { createElement(name: string, options?: ElementCreationOptions): HTMLElement } = canvasElement.ownerDocument;
    const createElement = document.createElement.bind(document);
    const elements = spyOn(document, 'createElement').mockImplementation((name, options) => {
      const element = createElement(name, options);
      if (element instanceof HTMLIFrameElement) {
        element.srcdoc = '<!doctype html><html lang="en"><title>Demo player</title><body>Demo player</body></html>';
      }
      return element;
    });
    return () => { elements.mockRestore(); };
  },
} satisfies Meta<typeof PaperMedia>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NoMedia: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement).toBeEmptyDOMElement();
    await expect(canvasElement.getBoundingClientRect().height).toBe(0);
  },
};

const figureArgs = { figure, previewUrl: thumbnail };
const wholeFigure = async (canvasElement: HTMLElement, width: number) => {
  const canvas = within(canvasElement);
  const image = canvas.getByRole<HTMLImageElement>('img');
  await image.decode();
  const button = canvas.getByRole('button', { name: 'Open figure 1' });
  await expect(canvasElement.ownerDocument.documentElement.clientWidth).toBe(width);
  await expect(image.getBoundingClientRect().width).toBe(width);
  await expect(image.getBoundingClientRect().height).toBeCloseTo(width * 256 / 960, 1);
  await expect(image).toHaveAttribute('src', thumbnail);
  await expect(button).toHaveStyle({ backgroundColor: 'rgb(255, 255, 255)' });
};

export const WideFigure: Story = {
  args: figureArgs,
  play: ({ canvasElement }) => wholeFigure(canvasElement, 390),
};

export const WideFigureDesktop: Story = {
  args: figureArgs,
  globals: { theme: 'light', viewport: { value: 'desktop' } },
  play: ({ canvasElement }) => wholeFigure(canvasElement, 1440),
};

export const FullResolution: Story = {
  args: figureArgs,
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    const open = canvas.getByRole('button', { name: 'Open figure 1' });
    const fullUrl = new URL(fullSize, location.href).href;
    await expect(performance.getEntriesByName(fullUrl)).toHaveLength(0);

    await userEvent.tab();
    await expect(open).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    const dialog = await body.findByRole('dialog', { name: 'Figure 1' });
    const image = within(dialog).getByRole<HTMLImageElement>('img');
    await image.decode();
    await expect(image.naturalWidth).toBe(960);
    await expect(image).toHaveAttribute('src', fullSize);
    await expect(performance.getEntriesByName(fullUrl)).toHaveLength(1);
    await expect(dialog.getBoundingClientRect().width).toBe(canvasElement.ownerDocument.documentElement.clientWidth);

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('dialog')).not.toBeInTheDocument());
    await expect(open).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(await body.findByRole('dialog', { name: 'Figure 1' })).toBeVisible();
  },
};

const captionArgs = { figure: detail };
export const CollapsedCaption: Story = {
  args: captionArgs,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const caption = canvas.getByText(figure.caption, { exact: true });
    const line = Number.parseFloat(getComputedStyle(caption).lineHeight);
    await expect(Math.abs(caption.getBoundingClientRect().height - line * 4)).toBeLessThan(0.125);
    await expect(await canvas.findByRole('button', { name: 'Show full caption' })).toHaveAttribute('aria-expanded', 'false');
  },
};

export const ExpandedCaption: Story = {
  args: captionArgs,
  globals: { theme: 'light' },
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    const previousSize = style.fontSize;
    style.fontSize = '150%';
    return () => { style.fontSize = previousSize; };
  },
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const caption = canvas.getByText(figure.caption, { exact: true });
    const collapsed = caption.getBoundingClientRect().height;
    await userEvent.click(await canvas.findByRole('button', { name: 'Show full caption' }));
    await expect(caption.getBoundingClientRect().height).toBeGreaterThan(collapsed);
    await expect(caption.scrollHeight).toBe(caption.clientHeight);
    await expect(canvas.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  },
};

export const UnavailableImage: Story = {
  args: { figure, previewUrl: invalidImage },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByRole('status')).toHaveTextContent('Figure unavailable.'));
    await expect(canvas.queryByRole('img')).not.toBeInTheDocument();
  },
};

const videoPoster: Story['play'] = async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  const play = canvas.getByRole('button', { name: 'Play video' });
  await expect(within(play).getByAltText('')).toHaveAttribute('src', poster);
  await expect(canvas.queryByRole('button', { name: 'Open figure 1' })).not.toBeInTheDocument();
  await expect(canvas.queryByLabelText('Video player')).not.toBeInTheDocument();
  await expect(canvas.queryByTitle('Video player')).not.toBeInTheDocument();
  await expect(performance.getEntriesByName(new URL(clip, location.href).href)).toHaveLength(0);
};

export const FilePoster = { args: { figure, video: file, previewUrl: poster }, play: videoPoster } satisfies Story;

export const FilePlaying: Story = {
  args: FilePoster.args,
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Play video' }));
    const video = canvas.getByLabelText<HTMLVideoElement>('Video player');
    await waitFor(() => expect(!video.paused && video.currentTime > 0).toBe(true));
    await expect(video).toHaveAttribute('src', clip);
    await expect(video.muted && video.playsInline).toBe(true);
    const { width, height } = video.getBoundingClientRect();
    await expect(width / height).toBeCloseTo(16 / 9, 2);
    video.pause();
    video.currentTime = 0;
    await waitFor(() => expect(video.paused && !video.seeking && video.currentTime === 0).toBe(true));
  },
};

export const YouTubePoster = { args: { video: youtube, previewUrl: poster }, play: videoPoster } satisfies Story;

export const YouTubePlayer: Story = {
  args: YouTubePoster.args,
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Play video' }));
    const player = canvas.getByTitle<HTMLIFrameElement>('Video player');
    await expect(player).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/SCOUTdemo00?autoplay=1&mute=1&playsinline=1');
    await waitFor(() => expect(player.contentDocument?.body).toHaveTextContent('Demo player'));
  },
};

export const PlaybackFailure: Story = {
  args: { video: { ...file, src: poster }, previewUrl: poster },
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Play video' }));
    await waitFor(() => expect(canvas.getByRole('status')).toHaveTextContent('Video unavailable.'));
    await expect(canvas.getByRole('link', { name: 'Open project page' })).toHaveAttribute('href', file.page);
  },
};
