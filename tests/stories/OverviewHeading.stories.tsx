import type { ComponentProps } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, within } from 'storybook/test';
import { ActionRow } from '../../src/ui/ActionRow';
import { AnchoredMenu } from '../../src/ui/AnchoredMenu';
import feedback from '../../src/ui/Feedback.module.css';
import { IconButton } from '../../src/ui/IconButton';
import { Stack } from '../../src/ui/Layout';
import { OverviewFacts, OverviewHeading } from '../../src/ui/OverviewHeading';
import styles from '../../src/ui/OverviewHeading.module.css';
import { LoadingState } from '../../src/ui/PageState';
import { PaperSection } from '../../src/ui/PaperSection';
import { SplitView } from '../../src/ui/SplitView';
import { ViewSwitch } from '../../src/ui/ViewSwitch';

const onDownload = fn();
const onMore = fn();
const summary = 'The robot learns when to move a gate.';
const source = 'https://example.invalid/workshop';

function Overview({ pane, loading, facts, ...heading }: ComponentProps<typeof OverviewHeading> & {
  takeaway: string;
  pane?: boolean;
  loading?: boolean;
  facts?: ComponentProps<typeof OverviewFacts>['facts'];
}) {
  const shape = loading ? [feedback.skeletonShape, styles.loadingShape].join(' ') : undefined;
  const content = (
    <article inert={loading}>
      <Stack gap="16">
        <div className={shape}><ViewSwitch value="overview" onChange={fn()} /></div>
        <div className={shape}><OverviewHeading {...heading} /></div>
        <div className={shape}><PaperSection heading="Summary"><p>{summary}</p></PaperSection></div>
        <div className={shape}><PaperSection heading="Abstract" foldable><p>A simulation evaluates movable gates.</p></PaperSection></div>
        <div className={shape}><PaperSection heading="Figures"><p>Gate positions in the test arena.</p></PaperSection></div>
        <div className={shape}><PaperSection heading="Relevance"><p>Matches motion planning.</p></PaperSection></div>
        {facts && <OverviewFacts facts={facts} />}
        <footer className={shape}>
          <ActionRow paperId="sample-gates" isUpload={false} saved={false} read={false} savePending={false}
            onPass={fn()} onSave={fn()} onMarkRead={fn()}>
            <AnchoredMenu trigger={<IconButton label="Download" icon="↓ •" aria-description="Available on this device" />}
              items={[{ id: 'pdf', label: 'Download PDF' }]} onSelect={onDownload} />
            <AnchoredMenu trigger={<IconButton label="More" icon="⋯" />}
              items={[{ id: 'hide', label: 'Hide paper' }]} onSelect={onMore} />
          </ActionRow>
        </footer>
      </Stack>
    </article>
  );
  const detail = loading ? <LoadingState label="Loading paper">{content}</LoadingState> : content;
  return pane ? <SplitView list={<a href="#paper/sample-gates">Open sample paper</a>} detail={detail} active="overview" /> : detail;
}

const meta = {
  title: 'OverviewHeading',
  component: Overview,
  args: {
    takeaway: 'A robot can plan around movable gates.',
    title: 'Path planning with movable gates',
    authors: [
      { name: 'Mira Sample', href: '#search?q=author%3A%22Mira%20Sample%22' },
      { name: 'Tom Example', href: '#search?q=author%3A%22Tom%20Example%22' },
    ],
  },
  parameters: {
    layout: 'fullscreen',
    viewport: { options: {
      phone: { name: 'Phone', styles: { width: '390px', height: '844px' } },
      tablet: { name: 'Tablet', styles: { width: '820px', height: '1180px' } },
      desktop: { name: 'Desktop', styles: { width: '1440px', height: '900px' } },
    } },
  },
  globals: { viewport: { value: 'desktop' } },
} satisfies Meta<typeof Overview>;

export default meta;
type Story = StoryObj<typeof meta>;

const headingOrder: Story['play'] = async ({ args, canvasElement, userEvent }) => {
  const canvas = within(canvasElement);
  const authors = args.authors.map(({ name }) => canvas.getByRole('link', { name }));
  const ordered = [
    canvas.getByRole('heading', { name: args.takeaway, level: 1 }),
    canvas.getByText(args.title),
    ...authors,
    canvas.getByRole('region', { name: 'Summary' }),
    canvas.getByRole('region', { name: 'Abstract' }),
    canvas.getByRole('region', { name: 'Figures' }),
    canvas.getByRole('region', { name: 'Relevance' }),
    canvas.getByRole('group', { name: 'Paper actions' }),
  ];
  for (const [i, element] of ordered.entries()) {
    const next = ordered[i + 1];
    if (next) await expect(element.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  if (args.pane) await userEvent.tab();
  await userEvent.tab();
  await expect(canvas.getByRole('tab', { name: 'Overview' })).toHaveFocus();
  for (const [i, author] of authors.entries()) {
    await expect(author).toHaveAttribute('href', args.authors[i]?.href);
    await userEvent.tab();
    await expect(author).toHaveFocus();
  }
};

export const Standalone: Story = { play: headingOrder };

export const Pane: Story = {
  args: { pane: true },
  globals: { viewport: { value: 'tablet' } },
  play: headingOrder,
};

export const SourceFacts: Story = {
  globals: { viewport: { value: 'phone' } },
  args: { facts: [
    { label: 'Venue', value: <a href={source}>Example Robotics Workshop</a> },
    { label: 'Published', value: 'Dec 9, 2026' },
  ] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const [venue] = canvas.getAllByRole('term');
    const definitions = canvas.getAllByRole('definition');
    await expect(venue).toHaveTextContent('Venue');
    await expect(venue?.nextElementSibling).toBe(definitions[0]);
    await expect(canvas.getByRole('link', { name: 'Example Robotics Workshop' })).toHaveAttribute('href', source);
    await expect(definitions[1]).toHaveTextContent('Dec 9, 2026');
  },
};

export const Fallback: Story = {
  args: { takeaway: ' ' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const heading = canvas.getByRole('heading', { name: args.title, level: 1 });
    await expect(canvas.getAllByText(args.title)).toEqual([heading]);
  },
};

const longestName = 'Leila-Fictitious-Sample-Researcher-Example-Placeholder-Name';

export const LongestText: Story = {
  globals: { theme: 'light', viewport: { value: 'phone' } },
  args: {
    takeaway: 'A small field robot maps blocked paths and finds its way back to the same charging station after a gate moves.',
    title: 'Testing long-horizon path planning with a wheeled robot in unfamiliar arenas with movable gates and obstacles',
    authors: [{ name: longestName, href: '#search?q=sample' }],
  },
  beforeEach: ({ canvasElement }) => {
    const { style } = canvasElement.ownerDocument.documentElement;
    const size = style.fontSize;
    style.fontSize = '150%';
    return () => { style.fontSize = size; };
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: args.takeaway })).toHaveStyle({ fontSize: '33px' });
    await expect(canvas.getByRole('link', { name: longestName })).toBeVisible();
    const { scrollWidth, clientWidth } = canvasElement.ownerDocument.documentElement;
    await expect(scrollWidth).toBe(clientWidth);
  },
};

const matchingShape: Story['play'] = async ({ args, canvasElement, mount }) => {
  const canvas = within(canvasElement);
  const boxes = () => ['Overview', args.takeaway, summary, 'Mark read'].map((text) => {
    const { x, y, width, height } = canvas.getByText(text).getBoundingClientRect();
    return { x, y, width, height };
  });
  await mount(<Overview {...args} />);
  await expect(canvas.getByRole('status', { name: 'Loading paper' })).toBeVisible();
  await expect(canvas.queryByRole('button', { name: 'Mark read' })).not.toBeInTheDocument();
  const loadingBoxes = boxes();
  await mount(<Overview {...args} loading={false} />);
  await expect(boxes()).toEqual(loadingBoxes);
  await mount(<Overview {...args} />);
};

export const LoadingStandalone: Story = { args: { loading: true }, play: matchingShape };
export const LoadingPane: Story = { ...Pane, args: { ...Pane.args, loading: true }, play: matchingShape };

export const DownloadAndMore: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    const download = canvas.getByRole('button', { name: 'Download' });
    await expect(download).toHaveAccessibleDescription('Available on this device');
    await userEvent.click(download);
    await userEvent.click(await body.findByRole('menuitem', { name: 'Download PDF' }));
    await expect(onDownload.mock.calls).toEqual([['pdf']]);

    const more = canvas.getByRole('button', { name: 'More' });
    more.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.click(await body.findByRole('menuitem', { name: 'Hide paper' }));
    await expect(onMore.mock.calls).toEqual([['hide']]);
    await expect(more).toHaveFocus();
  },
};
