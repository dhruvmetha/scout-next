import { expect, test } from '@playwright/test';
import { runnerImport } from 'vite';
import { loadCatalog } from '../../src/data/catalog';
import { fixtureGit } from '../../src/data/fixture-git';
import { githubReader } from '../../src/data/github';
import { orderCases } from '../parity/order-cases';
import { classicOrder } from './classic-order';

declare const libraryLists: Record<string, string[]>;
declare const _navList: { keys: string[] } | null;
declare function captureNavList(from: Element): void;
declare function dailyDestination(id: string): string;
declare function feedChipTargets(ids: string[]): Map<string, string>;

test.use({ serviceWorkers: 'block' });

// Vite's loader defaults NODE_ENV to development, which would affect other specs' builds.
const nodeEnv = process.env.NODE_ENV;
const { module: listOrder } = await runnerImport<typeof import('../../src/data/list-order')>('/src/data/list-order.ts').finally(() => {
  if (nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = nodeEnv;
});
const base = orderCases.find(run => run.screen === 'list');
if (base?.screen !== 'list') throw new Error('Missing Classic list fixture');
const { listName } = base;
const older = 'Older notes';
const empty = 'Empty notes';
const created = '2026-12-08T00:00:00Z';
const addedAt = { 'a-fold': created };
const notFor = ['excluded-fold'];
const definition = { created, at: created, interest: null, deleted: false };
const tails = Array.from({ length: 28 }, (_, index) => `tail-${String(index + 1).padStart(2, '0')}`);
const metadata = base.files['papers_database.csv'] ?? '';
const columns = metadata.slice(0, metadata.indexOf('\r\n')).split(',');
const candidates: Record<string, string>[] = [
  ...[...tails.toReversed(), 'star-fold'].map(id => ({
    id, title: `Pleats ${id}`, venue: 'CoRL 2026', date_found: '2026-01-01', matched_interests: 'Paper models',
    source_ref: id === 'star-fold' ? 'quickread:fixture:star:a-fold' : 'quickread:fixture:near:z-fold',
  })),
  { id: 'excluded-fold', title: 'Facets', matched_interests: 'Paper models', source_ref: 'quickread:fixture:near:a-fold' },
  { id: 'shared-fold', title: 'Crimp patterns', authors: 'Mira Example and Tess Sample', venue: 'CoRL 2026', matched_interests: 'Paper structures' },
  { id: 'single-fold', title: 'Gussets', authors: 'Mira Example', venue: 'CoRL 2026', matched_interests: 'Paper structures' },
  { id: 'miss', title: 'Moon craters' },
];
const files = {
  ...base.files,
  'papers_database.csv': metadata
    .replace('z-fold,Paper stars,Mira Example', 'z-fold,Paper stars,Tess Sample')
    .replace('year-fold,Paper kites,Mira Example', 'year-fold,Paper kites,Jon Blank')
    + candidates.map(row => columns.map(column => row[column] ?? '').join(',') + '\r\n').join(''),
  'papers_state.csv': base.files['papers_state.csv']?.replace(`a-fold,,,${listName},`, `a-fold,,,${listName}|${older},`) ?? '',
  'reading_lists.json': JSON.stringify({ schema: 1, lists: {
    'list-example': { ...definition, name: listName, names: [listName] },
    'list-older': { ...definition, name: older, names: [older], created: '2026-12-07T00:00:00Z' },
    'list-empty': { ...definition, name: empty, names: [empty] },
  } }),
};
const run = { ...base, files, preferences: {
  scholar_list_meta_v1: JSON.stringify({ [listName]: { ...definition, added: addedAt, notFor } }),
} };
const { signal } = new AbortController();
const reader = githubReader(fixtureGit(files), 'example-owner/fixture-library', 'main', signal);
const catalog = await loadCatalog({ ...reader, signal });
const leading = ['star-fold', ...tails];
const related = ['shared-fold', 'single-fold'];
const suggestions = [...leading, 'near-fold', ...related];

for (const { name, sort, members, expected = suggestions, venue = [], list = listName } of [
  { name: 'lists-members Best', sort: 'best', members: ['a-fold', 'z-fold', 'year-fold'] },
  { name: 'lists-members Latest', sort: 'latest', members: ['z-fold', 'a-fold', 'year-fold'] },
  { name: 'lists-member-scope Recently added keeps navigation past the mounted page', sort: 'new', members: ['a-fold', 'year-fold', 'z-fold'] },
  { name: 'lists-suggestions filters both sections and keeps the boundary', sort: 'new', members: ['a-fold', 'z-fold'],
    expected: [...leading, ...related], venue: ['CoRL'] },
  { name: 'lists-suggestions empty list', sort: 'new', members: [], expected: [], list: empty },
] as const) {
  test(name, async ({ page }) => {
    const classic = await classicOrder(page, { ...run, listName: list, sort, filters: { venue: [...venue] } });
    expect(classic).toEqual({ ids: [...members, ...expected], split: members.length });
    if (name.startsWith('lists-member-scope')) {
      const scope = await page.evaluate(() => {
        const posts = document.querySelectorAll('#feedList .post[data-key]');
        const post = posts[0];
        if (post) captureNavList(post);
        return { ids: _navList?.keys, mounted: posts.length };
      });
      expect(scope.ids).toEqual(classic.ids);
      expect(scope.mounted).toBeLessThan(classic.ids.length);
    }
    expect(listOrder.personalListOrder(catalog, list, sort, { interestIds: [], venueIds: venue, year: { mode: 'any' } }, addedAt, notFor))
      .toEqual({ memberIds: classic.ids.slice(0, members.length), suggestionIds: classic.ids.slice(members.length) });
  });
}

test('daily-swipe picks the same destination and keeps it when a new ranking arrives', async ({ page }) => {
  await classicOrder(page, run);
  const classic = await page.evaluate(({ old, id }) => {
    const captured = dailyDestination(id);
    libraryLists[old] = [];
    return { captured, prepared: feedChipTargets([id]).get(id), after: dailyDestination(id), miss: dailyDestination('miss') };
  }, { old: older, id: 'star-fold' });
  expect(classic).toEqual({ captured: older, prepared: listName, after: older, miss: 'To read' });

  expect(listOrder.nearestListId(catalog, 'star-fold')).toBe('list-older');
  expect(listOrder.nearestListId(catalog, 'miss')).toBe('to-read');
});
