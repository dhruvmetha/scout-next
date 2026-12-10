import { expect, type Page } from '@playwright/test';
import type { OrderCase } from '../parity/order-cases';
import { scoutServer } from './scout-server';

declare const _dataLoaded: boolean;
declare const Feed: { project: string | null; split: number };
declare const Search: { q: string; job: { committed: boolean } | null };
declare const SF: object;
declare function isOwner(): boolean;
declare function sortScreen(): OrderCase['screen'] | null;
declare function sortSet(screen: OrderCase['screen'], sort: OrderCase['sort']): void;
declare function setFilters(filters: OrderCase['filters']): void;
declare function feedPool(): object[];
declare function feedOrder(pool: object[]): string[];
declare function sfCompute(query: string, state: typeof SF): { records: { p: { id: string } }[] };

export async function classicOrder(page: Page, orderCase: OrderCase) {
  const { clock, files, preferences, screen, sort, query, filters } = orderCase;
  const listName = orderCase.screen === 'list' ? orderCase.listName : null;
  const routes = { foryou: '#all', following: '#following', list: '#list/' + encodeURIComponent(listName ?? ''),
    search: query ? '#search?q=' + encodeURIComponent(query) : '#search' };
  const server = await scoutServer(page.context(), files);
  try {
    await page.clock.setFixedTime(new Date(clock));
    await page.addInitScript(({ origin, preferences }) => {
      if (location.origin !== origin || location.pathname !== '/scholar-dashboard/') return;
      localStorage.setItem('scholar_target_v1', 'synthetic/private-papers@main');
      localStorage.setItem('gh_pat', 'synthetic-test-token');
      for (const [key, value] of Object.entries(preferences)) localStorage.setItem(key, value);
    }, { origin: server.origin, preferences });
    // Avoid holding the fixture server open on a browser connection after capture.
    await page.route(server.origin + '/**', route =>
      route.continue({ headers: { ...route.request().headers(), connection: 'close' } }));
    await page.goto(server.origin + '/scholar-dashboard/');
    await expect.poll(() => page.evaluate(() => typeof _dataLoaded === 'boolean' && _dataLoaded && isOwner())).toBe(true);

    await page.evaluate(hash => { location.hash = hash; }, routes[screen]);
    await expect.poll(() => page.evaluate(({ screen, listName, query }) => sortScreen() === screen
      && (screen !== 'list' || Feed.project === listName)
      && (screen !== 'search' || (Search.job?.committed === true && Search.q === query)),
    { screen, listName, query })).toBe(true);

    return await page.evaluate(({ screen, sort, filters, query }) => {
      sortSet(screen, sort);
      setFilters(filters);
      if (screen === 'search') return { ids: sfCompute(query, SF).records.map(record => record.p.id), split: null };
      const ids = feedOrder(feedPool());
      return { ids, split: screen === 'list' ? Feed.split : null };
    }, { screen, sort, filters, query });
  } finally {
    await server.close();
  }
}
