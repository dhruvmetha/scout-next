import { expect, test } from '@playwright/test';
import { build } from 'vite';
import { parseRoute } from '../../src/app/routes';
import type { Catalog } from '../../src/data/catalog';
import { readInterests } from '../../src/data/formats/directories';
import { readListDefinitions } from '../../src/data/formats/lists';
import { readPaperPair } from '../../src/data/formats/papers';
import { scoutServer } from './scout-server';

declare const ScoutDirectory: typeof import('../../src/data/list-directory');
declare const _dataLoaded: boolean;
declare function isOwner(): boolean;
declare function libraryGroups(): { key: string; label: string; papers: { id: string }[] }[];
declare function listLabel(label: string): string;
declare function setListSort(by: string, dir: string): void;
declare function setListOrder(order: string): void;
declare function setListQuery(query: string, now: boolean): void;
declare function setListRel(relevance: string): void;

const at = '2001-02-03T12:00:00Z';
const files = {
  'papers_database.csv': [
    'id,title,authors,headline,date_found,publishing_date,venue,relevance_tier,source_mode,matched_interests,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url,residual_score',
    'z-fold,Folded zinc,Ira Model,Quiet foil,2001-01-20,Jan 2001,Paper Symposium 2001,definitely,email,Creases,,,sample-alert,Folds=about,Opaque topic,,',
    'a-fold,Folded amber,Ira Model,Quiet foil,2001-01-20,Jan 2001,Paper Symposium 2001,definitely,,Creases,,,,Folds=about,,,',
    'new,Recent kite,Ada Paper,,2001-02-03,2000,Paper Symposium 2000,mildly,manual,Creases,,,,Folds=touches,,,-1',
    'read,Finished paper,Ada Paper,,2001-01-10,1999,Paper Symposium 1999,probably,,Creases,,,,Folds=partly,,,',
    'hidden,Hidden paper,Ada Paper,,2001-02-01,2001,Paper Symposium 2001,probably,,,,,,,,,',
  ].join('\n') + '\n',
  'papers_state.csv': [
    'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed',
    'z-fold,,true,,,Early label,,,,,,,',
    'a-fold,,,Starting set,,,,,,,,,',
    'new,,,Zine|To read,,,,,,,,,true',
    'read,true,,,,,,,,,,,',
    'hidden,true,true,Zine,,,true,,,,,,',
  ].join('\n') + '\n',
  'interests_database.csv': 'interest_name,category,relevance_mapping,status,related_to,discovered_from,date_added,date_updated,notes,aliases\n'
    + 'Folds,method,definitely,confirmed,,,,,,Creases\n',
  'reading_lists.json': JSON.stringify({ schema: 1, lists: {
    'list-zine': { name: 'Zine', names: ['Zine'], created: '2000-01-01', at, interest: null, deleted: false },
    'list-album': { name: 'Album', names: ['Album'], created: '2001-01-01', at: '2001-01-02', interest: null, deleted: false },
    'list-book': { name: 'Book', names: ['Book'], created: '2001-01-01', at: '2001-01-01', interest: null, deleted: false },
  } }),
};

const encoder = new TextEncoder();
const catalog: Catalog = {
  head: 'fixture', people: [],
  papers: readPaperPair(encoder.encode(files['papers_database.csv']), encoder.encode(files['papers_state.csv'])).rows,
  interests: readInterests(encoder.encode(files['interests_database.csv'])).rows,
  lists: readListDefinitions(files['reading_lists.json']),
};

test.use({ serviceWorkers: 'block' });

let directoryModule: string;
test.beforeAll(async () => {
  const built = await build({
    configFile: false,
    build: { write: false, minify: false, lib: { entry: 'src/data/list-directory.ts', formats: ['es'] } },
  });
  const output = (Array.isArray(built) ? built : [built]).flatMap(result => 'output' in result ? result.output : []);
  const code = output.find(chunk => chunk.type === 'chunk')?.code;
  if (!code) throw new Error('Missing directory module');
  directoryModule = code + '\nObject.assign(globalThis, { ScoutDirectory: { directoryGroups, directoryPapers } });';
});

const classic = test.extend<{ loaded: undefined }>({
  loaded: [async ({ page }, use) => {
    const server = await scoutServer(page.context(), files);
    try {
      await page.clock.setFixedTime(new Date(at));
      await page.addInitScript(({ origin, at }) => {
        if (location.origin !== origin || location.pathname !== '/scholar-dashboard/') return;
        localStorage.setItem('scholar_target_v1', 'synthetic/private-papers@main');
        localStorage.setItem('gh_pat', 'synthetic-test-token');
        localStorage.setItem('scholar_reading_v1', JSON.stringify({ 'a-fold': { pos: 2, pages: 8, at, dev: 'Fixture' } }));
      }, { origin: server.origin, at });
      await page.route(server.origin + '/**', route =>
        route.request().url().endsWith('/__test__/directory.js')
          ? route.fulfill({ body: directoryModule, contentType: 'text/javascript' })
          : route.continue({ headers: { ...route.request().headers(), connection: 'close' } }));
      await page.goto(server.origin + '/scholar-dashboard/');
      await expect.poll(() => page.evaluate(() => typeof _dataLoaded === 'boolean' && _dataLoaded && isOwner())).toBe(true);
      await page.addScriptTag({ type: 'module', url: server.origin + '/__test__/directory.js' });
      await use(undefined);
    } finally {
      await server.close();
    }
  }, { auto: true }],
});

classic('lists-directory-order and lists-saved match all six r49 group sequences', async ({ page }) => {
  await page.evaluate(() => { location.hash = '#lists'; });
  for (const by of ['created', 'updated', 'name'] as const) {
    for (const dir of ['asc', 'desc'] as const) {
      const groups = await page.evaluate(({ by, dir }) => {
        setListSort(by, dir);
        return libraryGroups().map(group => ({ label: listLabel(group.label), paperIds: group.papers.map(p => p.id) }));
      }, { by, dir });
      expect(groups).toContainEqual({ label: 'Saved', paperIds: ['z-fold', 'new'] });
      const next = await page.evaluate(({ catalog, by, dir, at }) =>
        ScoutDirectory.directoryGroups(catalog, { owner: true, sort: { by, dir }, reading: { 'a-fold': { pos: 2, at } } })
          .map(({ label, paperIds }) => ({ label, paperIds })), { catalog, by, dir, at });
      expect(next).toEqual(groups);
    }
  }
});

classic('lists-directory-tools matches the complete r49 drill-downs and edition counts', async ({ page }) => {
  const cases = [
    { hash: '#top', title: 'Top Papers', sort: 'best', wire: 'best', ids: ['a-fold', 'z-fold'] },
    { hash: '#interest/creases', title: 'Folds', sort: 'best', wire: 'best' },
    { hash: '#interest/creases', title: 'Folds', sort: 'new', wire: 'added', relevance: 'mildly' },
    { hash: '#venue/Paper%20Symposium', title: 'Paper Symposium', sort: 'latest', wire: 'published', query: 'FOIL ira' },
    { hash: '#venue/Paper%20Symposium', title: 'Paper Symposium', sort: 'latest', wire: 'published', ids: ['z-fold', 'a-fold', 'new'] },
    { hash: '#venue/Paper%20Symposium', title: 'Paper Symposium', sort: 'new', wire: 'added', ids: ['new', 'z-fold', 'a-fold'] },
    { hash: '#venue/Paper%20Symposium/2001', title: 'Paper Symposium 2001', sort: 'new', wire: 'added' },
    { hash: '#venue/Paper%20Symposium/1999', title: 'Paper Symposium', sort: 'best', wire: 'best' },
  ] as const;
  for (const item of cases) {
    await page.evaluate(hash => { location.hash = hash; }, item.hash);
    await expect(page.getByRole('heading', { name: item.title, exact: true })).toBeVisible();
    const query = 'query' in item ? item.query : '';
    const relevance = 'relevance' in item ? item.relevance : 'all';
    await page.evaluate(({ wire, query, relevance }) => {
      setListOrder(wire);
      setListRel(relevance);
      setListQuery(query, true);
    }, { wire: item.wire, query, relevance });
    const tangential = page.getByRole('button', { name: /^Show \d+ tangential papers?$/ });
    if (await tangential.isVisible()) await tangential.dispatchEvent('click');
    const actual = await page.locator('#lpBody [data-key]').evaluateAll(rows => rows.map(row => row.getAttribute('data-key')));
    if ('ids' in item) expect(actual).toEqual(item.ids);
    const route = parseRoute(item.hash, '/scout-next/', '/scout-next/');
    if (route.kind !== 'top' && route.kind !== 'interest' && route.kind !== 'venue') throw new Error('Invalid fixture route');
    const drillDown = route.kind === 'venue' ? route : route.kind === 'interest'
      ? { kind: route.kind, name: route.name } as const : { kind: route.kind } as const;
    const result = await page.evaluate(({ catalog, drillDown, sort, query, relevance }) =>
      ScoutDirectory.directoryPapers(catalog, drillDown, { sort, query, relevance }),
    { catalog, drillDown, sort: item.sort, query, relevance } as const);
    expect(result.ids).toEqual(actual);
    expect(result.title).toBe(item.title);
    for (const { year, count } of result.editions) {
      await expect(page.getByRole('group', { name: 'Year' }).getByRole('button', { name: new RegExp(`^${String(year)}\\s*${String(count)}$`) })).toBeVisible();
    }
    if (route.kind === 'venue') {
      expect(result.editions).toEqual([{ year: 2001, count: 2 }, { year: 2000, count: 1 }]);
      const count = route.year === 2001 ? 2 : 3;
      await expect(page.getByRole('group', { name: 'Relevance' }).getByRole('button', { name: 'All ' + String(count) })).toBeVisible();
      expect(result.relevanceCounts).toEqual({ all: count, definitely: 2, probably: 0, mildly: count - 2 });
      await expect(page.getByRole('group', { name: 'Year' }).getByRole('button', { name: /All years\s*3/ })).toBeVisible();
      expect(result.editionTotal).toBe(3);
    }
  }
});

classic('people-hidden-email, people-hidden-venues and people-hidden-topics keep the r49 route fallbacks',
  async ({ page }) => {
    for (const hash of ['#email', '#latest', '#alert/Mail', '#venues', '#group/Early%20label', '#interests/groups', '#interests/interests']) {
      const expected = hash.startsWith('#interests/') ? 'interests' : 'all';
      await page.evaluate(value => { location.hash = value; }, hash);
      await expect(page).toHaveURL(new RegExp('#' + expected + '$'));
      expect(parseRoute(hash, '/scout-next/', '/scout-next/')).toEqual({ kind: expected });
    }
  });
