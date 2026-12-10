import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createScoutHistory, useScoutHistory } from '../../src/app/history';
import { hrefFor, type Route } from '../../src/app/routes';
import { ViewSwitch } from '../../src/ui/ViewSwitch';
import { mount } from './mount';

const base = '/scout-next/';
const originalUrl = location.href;
const overview = { kind: 'paper', id: 'fixture-motion', view: 'overview' } satisfies Route;
const source = {
  route: { kind: 'list', name: 'Motion & Touch' },
  sort: 'new',
  filters: { interestIds: ['Motion'], venueIds: [], year: { mode: 'any' } },
} as const;

const scrollElement = () => document.querySelector('main');

function Fixture({ navigation }: { navigation: ReturnType<typeof createScoutHistory> }) {
  const { route, overlayOpen } = useScoutHistory(navigation);
  return (
    <>
      <button onClick={() => { navigation.navigate({ kind: 'all' }); }}>For you</button>
      <button onClick={() => { navigation.navigate({ kind: 'following' }); }}>Following</button>
      <input aria-label="Search" onInput={(event) => {
        navigation.navigate({ kind: 'search', query: event.currentTarget.value });
      }} />
      <a href={hrefFor(overview, base, true)} onClick={(event) => {
        event.preventDefault();
        navigation.navigate(overview, { source });
      }}>Open paper</a>
      <button onClick={(event) => { navigation.openOverlay(event.currentTarget); }}>Open menu</button>
      {overlayOpen && <section role="dialog" aria-label="Menu">Menu</section>}
      {route.kind === 'paper' && (
        <ViewSwitch value={route.view} onChange={(view, options) => {
          navigation.navigate({ kind: 'paper', id: route.id, view }, options);
        }} />
      )}
      <main aria-label="Listing" style={{ height: 120, overflow: 'auto' }}>
        <div style={{ height: 800 }}><h1>{route.kind}</h1></div>
      </main>
    </>
  );
}

function start(hash = '#all', canFollow = true) {
  history.replaceState(null, '', base + hash);
  const navigation = createScoutHistory({ base, sharePages: true, scrollElement, canFollow: () => canFollow });
  mount(<Fixture navigation={navigation} />);
  return navigation;
}

async function at(hash: string, scroll: number) {
  await expect.poll(() => [location.hash, scrollElement()?.scrollTop]).toEqual([hash, scroll]);
}

function scrollTo(top: number) {
  scrollElement()?.scrollTo(0, top);
}

afterEach(() => {
  history.replaceState(null, '', originalUrl);
});

beforeEach(() => {
  history.pushState(null, '', originalUrl);
});

it('restores each visit to a repeated hash on browser Back and Forward', async () => {
  start();
  await at('#all', 0);
  const length = history.length;
  scrollTo(130);
  await page.getByRole('button', { name: 'Following' }).click();
  await at('#following', 0);
  scrollTo(170);
  await page.getByRole('button', { name: 'For you' }).click();
  await at('#all', 0);
  expect(history.length).toBe(length + 2);
  scrollTo(260);
  history.back();
  await at('#following', 170);
  history.back();
  await at('#all', 130);
  history.forward();
  await at('#following', 170);
  history.forward();
  await at('#all', 260);
});

it('reselects the current feed at the top without another entry', async () => {
  start('');
  await at('', 0);
  const length = history.length;
  scrollTo(130);
  await page.getByRole('button', { name: 'For you' }).click();
  await at('', 0);
  expect(history.length).toBe(length);
});

it('pushes the first committed search and replaces subsequent edits', async () => {
  start();
  await at('#all', 0);
  const length = history.length;
  scrollTo(130);
  const search = page.getByRole('textbox', { name: 'Search' });
  await search.fill('motion');
  await at('#search?q=motion', 0);
  expect(history.length).toBe(length + 1);
  scrollTo(170);
  await search.fill('motion planning');
  await at('#search?q=motion%20planning', 0);
  expect(history.length).toBe(length + 1);
  history.back();
  await at('#all', 130);
});

it('replaces the paper view, retains Overview scroll, and returns to the source entry', async () => {
  const navigation = start('#list/Motion%20%26%20Touch');
  await at('#list/Motion%20%26%20Touch', 0);
  scrollTo(130);
  const length = history.length;
  const link = page.getByRole('link', { name: 'Open paper' });
  await expect.element(link).toHaveAttribute('href', '/scout-next/p/fixture-motion/#paper/fixture-motion');
  await link.click();
  await at('#paper/fixture-motion', 0);
  expect(location.pathname).toBe('/scout-next/p/fixture-motion/');
  expect(navigation.getSnapshot().entry.source).toEqual(source);
  expect(navigation.getSnapshot().entry.selectedPaper).toBe('fixture-motion');
  scrollTo(210);
  await page.getByRole('tab', { name: 'Paper' }).click();
  await at('#paper/fixture-motion/read', 0);
  expect(navigation.getSnapshot().entry.view).toBe('paper');
  await page.getByRole('tab', { name: 'Overview' }).click();
  await at('#paper/fixture-motion', 210);
  expect(history.length).toBe(length + 1);
  history.back();
  await at('#list/Motion%20%26%20Touch', 130);
  expect(location.pathname).toBe(base);
});

it('uses one Back press to dismiss an overlay and restore the trigger focus', async () => {
  start();
  await page.getByRole('button', { name: 'Following' }).click();
  await at('#following', 0);
  const length = history.length;
  scrollTo(130);
  const trigger = page.getByRole('button', { name: 'Open menu' });
  await trigger.click();
  await expect.element(page.getByRole('dialog', { name: 'Menu' })).toBeVisible();
  expect(history.length).toBe(length + 1);
  document.querySelector<HTMLInputElement>('input')?.focus();
  history.back();
  await expect.element(page.getByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
  await at('#following', 130);
  history.back();
  await at('#all', 0);
});

it.each([
  ['#following', '#all'],
  ['#people', '#interests'],
])('replaces %s with %s when Following is unavailable', async (hash, redirect) => {
  const length = history.length;
  start(hash, false);
  await at(redirect, 0);
  expect(history.length).toBe(length);
});

it('starts a native hash visit at the top without forgetting the previous entry', async () => {
  start();
  await at('#all', 0);
  scrollTo(130);
  location.hash = '#library';
  await at('#lists', 0);
  history.back();
  await at('#all', 130);
});
