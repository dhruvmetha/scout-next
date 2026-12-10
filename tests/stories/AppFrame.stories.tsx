import { useEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, waitFor, within } from 'storybook/test';
import { AppFrame } from '../../src/ui/AppFrame';
import { Button } from '../../src/ui/Button';
import { DirectoryRow } from '../../src/ui/DirectoryRow';
import feedback from '../../src/ui/Feedback.module.css';
import { IconButton } from '../../src/ui/IconButton';
import { Cluster, Stack } from '../../src/ui/Layout';
import { ErrorState, LoadingState } from '../../src/ui/PageState';
import { TextField } from '../../src/ui/TextField';

function paper(loading: boolean) {
  const shape = loading ? feedback.skeletonShape : undefined;
  return <Stack gap="8"><strong className={shape}>Robots learn to sort shapes</strong><span className={shape}>Ada Example</span></Stack>;
}

const meta = {
  title: 'AppFrame',
  component: AppFrame,
  parameters: {
    layout: 'fullscreen',
    viewport: {
      options: {
        phone: { name: 'Phone', styles: { width: '390px', height: '844px' } },
        wide: { name: 'Wide', styles: { width: '1180px', height: '820px' } },
      },
    },
  },
  globals: { viewport: { value: 'wide' } },
  args: {
    header: <><strong>Scout</strong><IconButton label="Search" icon="⌕" /></>,
    children: paper(false),
    drawer: (
      <nav aria-label="Scout">
        <DirectoryRow label="Lists" destination="#lists" />
        <DirectoryRow label="Interests" destination="#interests" />
        <DirectoryRow label="People you follow" destination="#people" />
        <DirectoryRow label="To review" destination="#lists" />
        <DirectoryRow label="Weekly note" destination="#interests" />
        <DirectoryRow label="Settings" destination="#settings" />
      </nav>
    ),
    open: false,
    onOpenChange: fn(),
  },
  render: function Fixture(args) {
    const [open, setOpen] = useState(args.open);
    useEffect(() => {
      const back = () => { setOpen(false); };
      window.addEventListener('popstate', back);
      return () => { window.removeEventListener('popstate', back); };
    }, []);
    return (
      <AppFrame {...args} open={open} onOpenChange={(next) => {
        setOpen(next);
        args.onOpenChange(next);
      }}>
        <main>{args.children}</main>
      </AppFrame>
    );
  },
} satisfies Meta<typeof AppFrame>;

export default meta;
type Story = StoryObj<typeof meta>;

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

function move(target: Element, x: number, buttons = 0) {
  target.dispatchEvent(new PointerEvent('pointermove', {
    bubbles: true, pointerType: 'mouse', clientX: x, clientY: 300, buttons,
  }));
}

function touch(target: Element, type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel', x: number, time: number) {
  const point = { identifier: 1, target, clientX: x, clientY: 300 };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    changedTouches: { value: [point] },
    touches: { value: type === 'touchend' || type === 'touchcancel' ? [] : [point] },
    timeStamp: { value: time },
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

export const SignedOut: Story = {
  args: { drawer: null, header: <><strong>Scout</strong><IconButton label="Sign in" icon="⚿" /></>, children: null },
  play: async () => {
    await expect(screen.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(screen.queryByRole('button', { name: 'Menu' })).not.toBeInTheDocument();
  },
};

export const Loading: Story = {
  args: { children: <LoadingState label="Loading papers">{paper(true)}</LoadingState> },
  play: async () => {
    await expect(screen.getByRole('status', { name: 'Loading papers' })).toBeVisible();
    await expect(screen.getByRole('button', { name: 'Search' })).toBeVisible();
  },
};

export const Loaded: Story = {
  play: async () => {
    const bar = screen.getByRole('banner').getBoundingClientRect();
    const search = screen.getByRole('button', { name: 'Search' }).getBoundingClientRect();
    await expect(bar.left).toBe(0);
    await expect(bar.right).toBe(window.innerWidth);
    await expect(bar.right - search.right).toBeLessThan(24);
  },
};

export const DrawerOpen: Story = {
  args: { open: true },
  globals: { theme: 'light' },
  play: async ({ userEvent }) => {
    const drawer = await screen.findByRole('dialog', { name: 'Menu' });
    await expect(within(drawer).getByRole('link', { name: 'Lists' })).toHaveFocus();
    await expect(within(drawer).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '#settings');
    await waitFor(async () => { await expect(drawer.getBoundingClientRect().left).toBe(0); });
    const outside = document.elementFromPoint(window.innerWidth - 1, 300);
    if (!outside) throw new Error('The drawer must leave room for an outside tap');
    await expect(getComputedStyle(outside).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    await userEvent.click(outside);
    await waitFor(async () => { await expect(screen.getByRole('button', { name: 'Menu' })).toHaveFocus(); });
  },
};

export const ReturnOffer: Story = {
  args: { children: <Cluster gap="8"><span>New papers available</span><Button variant="quiet">Show</Button></Cluster> },
  play: async () => {
    await expect(screen.getByText('New papers available', { exact: true })).toBeVisible();
  },
};

export const PendingRetry: Story = {
  args: { children: <ErrorState message="Not saved yet" action={<Button variant="quiet">Retry now</Button>} /> },
  play: async () => {
    await expect(screen.getByRole('alert')).toHaveTextContent('Not saved yet');
    await expect(screen.getByRole('button', { name: 'Retry now' })).toBeEnabled();
  },
};

export const KeyboardDismissal: Story = {
  play: async ({ userEvent }) => {
    const opener = screen.getByRole('button', { name: 'Menu' });
    opener.focus();
    await userEvent.keyboard('{Enter}');
    const drawer = await screen.findByRole('dialog', { name: 'Menu' });
    await expect(within(drawer).getByRole('link', { name: 'Lists' })).toHaveFocus();
    await userEvent.tab({ shift: true });
    await expect(within(drawer).getByRole('link', { name: 'Settings' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    await waitFor(async () => { await expect(opener).toHaveFocus(); });
    await expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument();
  },
};

export const BackDismissal: Story = {
  play: async ({ userEvent }) => {
    const before = screen.getByText('Ada Example').getBoundingClientRect();
    const opener = screen.getByRole('button', { name: 'Menu' });
    await userEvent.click(opener);
    await screen.findByRole('dialog', { name: 'Menu' });
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(async () => { await expect(opener).toHaveFocus(); });
    await expect(screen.getByText('Ada Example').getBoundingClientRect().toJSON()).toEqual(before.toJSON());
  },
};

export const FineHover: Story = {
  play: async ({ userEvent }) => {
    const target = document.body;
    const opener = screen.getByRole('button', { name: 'Menu' });
    move(target, 7);
    await pause(240);
    await expect(opener).toHaveAttribute('aria-expanded', 'false');
    move(target, 6);
    await pause(90);
    await expect(opener).toHaveAttribute('aria-expanded', 'false');
    const drawer = await screen.findByRole('dialog', { name: 'Menu' });
    move(target, window.innerWidth - 1);
    await pause(140);
    await expect(drawer).toBeVisible();
    await waitFor(async () => { await expect(opener).toHaveFocus(); });
    move(target, 6);
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Menu' })).getByText('Scout'));
    move(target, window.innerWidth - 1);
    await pause(350);
    await expect(screen.getByRole('dialog', { name: 'Menu' })).toBeVisible();
  },
};

export const Touch: Story = {
  globals: { viewport: { value: 'phone' } },
  parameters: { touch: true },
  play: async () => {
    const target = screen.getByText('Ada Example');
    const opener = screen.getByRole('button', { name: 'Menu' });
    const preview = screen.getByText('Lists', { exact: true }).closest('aside');
    if (!preview) throw new Error('The drawer needs a touch preview');
    await document.fonts.ready;
    const width = preview.getBoundingClientRect().width;
    touch(target, 'touchstart', 24, 0);
    touch(target, 'touchmove', 59, 200);
    await waitFor(async () => { await expect(preview.getBoundingClientRect().right).toBeCloseTo(35, 0); });
    await expect(opener).toHaveAttribute('aria-expanded', 'false');
    touch(target, 'touchend', 59, 400);
    await waitFor(async () => { await expect(preview).not.toBeVisible(); });
    touch(target, 'touchstart', 48, 800);
    touch(target, 'touchmove', 48 + width / 3 + 2, 1000);
    touch(target, 'touchend', 48 + width / 3 + 2, 1200);
    const drawer = await screen.findByRole('dialog', { name: 'Menu' });
    await waitFor(async () => {
      await expect(preview).not.toHaveAttribute('data-swiping');
      await expect(drawer.getBoundingClientRect().left).toBe(0);
    });
    touch(drawer, 'touchstart', 140, 1600);
    touch(drawer, 'touchmove', 105, 1620);
    touch(drawer, 'touchend', 105, 1630);
    await waitFor(async () => { await expect(opener).toHaveFocus(); });
    await waitFor(async () => { await expect(preview).not.toBeVisible(); });
  },
};

export const ReservedEdge: Story = {
  globals: { viewport: { value: 'phone' } },
  play: async () => {
    const target = screen.getByText('Ada Example');
    for (const x of [23, 49]) {
      touch(target, 'touchstart', x, 0);
      await expect(touch(target, 'touchmove', x + 160, 100)).toBe(false);
      touch(target, 'touchend', x + 160, 200);
    }
    await expect(screen.getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-expanded', 'false');
  },
};

export const ActiveControls: Story = {
  args: { children: <TextField label="Search papers" value="" onChange={fn()} /> },
  play: async () => {
    const input = screen.getByRole('textbox', { name: 'Search papers' });
    input.focus();
    move(input, 6, 1);
    move(input, 6);
    await pause(240);
    touch(input, 'touchstart', 32, 0);
    await expect(touch(input, 'touchmove', 172, 100)).toBe(false);
    touch(input, 'touchend', 172, 200);
    await expect(input).toHaveFocus();
    await expect(screen.getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-expanded', 'false');
  },
};

export const SidewaysScroller: Story = {
  args: {
    children: (
      <div role="region" aria-label="Paper carousel" tabIndex={0} ref={(element) => {
        if (element) {
          element.style.width = '190px';
          element.style.overflowX = 'auto';
          element.style.whiteSpace = 'nowrap';
        }
      }}>
        <span>A long invented carousel item with its own horizontal scroll</span>
      </div>
    ),
  },
  play: async () => {
    const target = screen.getByText('A long invented carousel item with its own horizontal scroll');
    touch(target, 'touchstart', 32, 0);
    await expect(touch(target, 'touchmove', 172, 100)).toBe(false);
    touch(target, 'touchend', 172, 200);
    await expect(screen.getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-expanded', 'false');
  },
};

export const ReducedMotion: Story = {
  globals: { viewport: { value: 'phone' } },
  beforeEach: () => {
    const matchMedia = window.matchMedia.bind(window);
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    Object.defineProperty(media, 'matches', { value: true });
    window.matchMedia = (query) => query === media.media ? media : matchMedia(query);
    const style = document.documentElement.style;
    style.setProperty('--duration-sheet', '0ms');
    return () => {
      window.matchMedia = matchMedia;
      style.removeProperty('--duration-sheet');
    };
  },
  play: async () => {
    const target = screen.getByText('Ada Example');
    const preview = screen.getByText('Lists', { exact: true }).closest('aside');
    if (!preview) throw new Error('The drawer needs a touch preview');
    touch(target, 'touchstart', 32, 0);
    touch(target, 'touchmove', 190, 100);
    await expect(preview).not.toBeVisible();
    touch(target, 'touchend', 190, 120);
    const drawer = await screen.findByRole('dialog', { name: 'Menu' });
    await expect(drawer.getBoundingClientRect().left).toBe(0);
  },
};
