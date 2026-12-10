import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Catalog, Paper } from '../../src/data/catalog';
import {
  filterChoices, filterLoad, filterState, matchesFilters, setFilters, sortLoad, sortSet, type FiltersDraft,
} from '../../src/data/filters';

const empty: FiltersDraft = { interestIds: [], venueIds: [], year: { mode: 'any' } };
const stamp = '2001-02-03T00:00:00Z';
const catalog: Catalog = {
  head: 'example-head', papers: [], people: [],
  interests: [
    { interest_name: 'Folds', status: 'confirmed', relevance_mapping: 'definitely', aliases: 'Origami' },
    { interest_name: 'Shapes', status: 'confirmed', relevance_mapping: 'probably' },
  ],
  lists: { 'list-models': { name: 'Models', names: ['Old models', 'Models'], created: stamp, at: stamp,
    deleted: false, interest: 'Origami' } },
};

function paper(id: string, fields: Partial<Paper>): Paper {
  return { id, title: id, ...fields };
}

test('matches any selection within a section and requires every section', () => {
  const draft: FiltersDraft = { interestIds: ['Origami', 'Shapes'], venueIds: ['CoRL', 'ICRA'],
    year: { mode: 'range', from: 2025, to: 2025 } };
  const pool = [
    paper('first', { matched_interests: 'Folds', venue: 'Conference on Robot Learning 2025', publishing_date: '2024-11-04' }),
    paper('second', { matched_interests: 'Shapes', venue: 'ICRA 2025' }),
    paper('wrong-interest', { venue: 'ICRA 2025' }),
    paper('wrong-venue', { matched_interests: 'Shapes', venue: 'RSS 2025' }),
    paper('wrong-year', { matched_interests: 'Folds', venue: 'CoRL 2024' }),
  ];
  expect(pool.filter(row => matchesFilters(row, draft, 'foryou', catalog)).map(row => row.id)).toEqual(['first', 'second']);
});

test('counts each facet with its section removed, using only list members and keeping zero-count choices', () => {
  const members = [
    paper('fold', { matched_interests: 'Origami', venue: 'ICRA 2025' }),
    paper('shape', { matched_interests: 'Shapes', venue: 'ICRA 2025' }),
    paper('wrong-year', { matched_interests: 'Shapes', venue: 'ICRA 2024' }),
    paper('no-venue', { matched_interests: 'Folds', venue: 'arXiv', publishing_date: '2025' }),
  ];
  const suggestion = paper('suggestion', { matched_interests: 'Folds', venue: 'CoRL 2025' });
  const choices = filterChoices(members, {
    interestIds: ['Origami'], venueIds: ['ICRA', 'RSS'], year: { mode: 'since', since: 2025 },
  }, 'list', { ...catalog, papers: [...members, suggestion] });
  expect(choices.interests).toEqual([
    { id: 'Folds', label: 'Folds', count: 1, checked: true, group: 'Core' },
    { id: 'Shapes', label: 'Shapes', count: 1, checked: false, group: 'Related' },
  ]);
  expect(choices.venues).toEqual([
    { id: 'ICRA', label: 'ICRA', count: 1, checked: true },
    { id: 'RSS', label: 'RSS', count: 0, checked: true },
    { id: 'No venue yet', label: 'No venue yet', count: 1, checked: false },
  ]);
  expect(choices.years).toEqual([2025, 2024]);
  expect(choices.matchingCount).toBe(1);
  expect(choices).not.toHaveProperty('lists');
  expect(choices).not.toHaveProperty('show');
});

test('a touches-only match belongs to its Search interest', () => {
  const row = paper('touches', { matched_interests: 'Origami', machine_strengths: 'Origami=touches' });
  const draft = { ...empty, interestIds: ['Folds'] };
  expect(matchesFilters(row, draft, 'following', catalog)).toBe(false);
  expect(matchesFilters(row, draft, 'search', catalog)).toBe(true);
});

test('Search facets retain Show and list filters on the word-matching pool', () => {
  const pool = [
    paper('read', { matched_interests: 'Folds', venue: 'Findings of ACL 2025', is_read: 'true', user_lists: 'Old models' }),
    paper('unread', { matched_interests: 'Folds', venue: 'Findings of ACL 2025', user_lists: 'Models' }),
    paper('unlisted', { matched_interests: 'Shapes', venue: 'RSS 2025', is_read: 'true' }),
  ];
  const anotherWord = paper('comet', { matched_interests: 'Shapes', venue: 'CoRL 2025', is_read: 'true', user_lists: 'Models' });
  const choices = filterChoices(pool, { ...empty, show: 'read', listIds: ['list-models', 'to-read'] }, 'search', {
    ...catalog, papers: [...pool, anotherWord],
  });
  expect(choices.lists).toEqual([
    { id: 'to-read', label: 'Reading list', checked: true }, { id: 'list-models', label: 'Models', checked: true },
  ]);
  expect(choices.interests.map(({ count }) => count)).toEqual([1, 0]);
  expect(choices.venues.map(({ id, count }) => [id, count])).toEqual([['Findings of ACL', 1], ['RSS', 0]]);
  expect(choices.matchingCount).toBe(1);
});

test('orders the common venues by pool frequency before applying the draft', () => {
  const pool = ['CoRL 2025', 'ICRA 2025', 'CoRL 2024', 'RSS 2025', 'ICML 2025', 'ICLR 2025', 'IROS 2025', 'WACV 2025']
    .map((venue, index) => paper(`fixture-${String(index)}`, { venue }));
  const choices = filterChoices(pool, { ...empty, year: { mode: 'since', since: 2025 } }, 'foryou', catalog);
  expect(choices.venues.map(({ label }) => label)).toEqual(['CoRL', 'ICLR', 'ICML', 'ICRA', 'IROS', 'RSS', 'WACV']);
});

test('files classic venue variants under their established labels', () => {
  const pool = [
    'ICRA 2025 Workshop', 'Paper folding workshop', 'Ph.D. dissertation', 'Submitted to ICRA',
    'IEEE Transactions on Robotics (Early access)', 'Paper Studies (Online) 2025',
  ].map((venue, index) => paper(`fixture-${String(index)}`, { venue }));
  expect(filterChoices(pool, empty, 'foryou', catalog).venues.map(({ id }) => id)).toEqual([
    'ICRA Workshops', 'Other workshops', 'Paper Studies', 'T-RO', 'Theses', 'No venue yet',
  ]);
});

test('uses the configured Findings of ACL pattern for a multiline venue', () => {
  const row = paper('findings', { venue: 'Findings of ACL\nVolume 2' });
  expect(matchesFilters(row, { ...empty, venueIds: ['Findings of ACL'] }, 'foryou', catalog)).toBe(true);
});

test('uses the New York year for presets and retains selected custom endpoints', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T02:00:00Z'));
  const year = { mode: 'range', from: 2001, to: 2003 } as const;
  const choices = filterChoices([], { ...empty, year }, 'search', catalog);
  expect(choices.sinceYears).toEqual([2025, 2024, 2023, 2021]);
  expect(choices.years).toEqual([2003, 2001]);
  expect(choices.year).toEqual(year);
  expect(choices.show).toBe('all');
});

test('ignores an invalid year and accepts a custom range entered in either order', () => {
  const row = paper('fold', { publishing_date: '2025' });
  expect(matchesFilters(row, { ...empty, year: { mode: 'since', since: NaN } }, 'foryou', catalog)).toBe(true);
  expect(matchesFilters(row, { ...empty, year: { mode: 'range', from: 2026, to: 2024 } }, 'foryou', catalog)).toBe(true);
});

const values = new Map<string, string>();
const setItem = vi.fn((key: string, value: string) => { values.set(key, value); });
const v1 = 'sx-preview-scholar_filters_v1';
const v2 = 'sx-preview-scholar_filters_v2';

beforeEach(() => {
  values.clear();
  setItem.mockClear();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('migrates valid legacy years once, preserving v1 and classic storage', () => {
  const legacy = '{"foryou":{"venue":["ICRA","ICRA"],"year":["2005",2001,2003]},"list":{"year":[]}}';
  values.set(v1, legacy);
  values.set('scholar_filters_v2', '{"foryou":{"venue":["RSS"]}}');
  const first = filterLoad();
  expect(first.foryou).toEqual({ interestIds: [], venueIds: ['ICRA'], year: { mode: 'range', from: 2001, to: 2005 } });
  expect(first.list).toEqual(empty);
  expect(filterLoad()).toEqual(first);
  expect(setItem.mock.calls.map(([key]) => key)).toEqual([v2]);
  expect(values.get(v1)).toBe(legacy);
  expect(values.get('scholar_filters_v2')).toBe('{"foryou":{"venue":["RSS"]}}');
});

test('defaults a corrupt preference without replacing it with legacy storage', () => {
  values.set(v1, '{"search":{"year":[2001]}}');
  values.set(v2, '{"search":{"year":{"mode":"since","since":[]}}}');
  expect(filterLoad().search).toEqual({ ...empty, show: 'all', listIds: [] });
  expect(setItem).not.toHaveBeenCalled();
});

test('a dismissed zero-match draft and a chip removal affect only the intended applied values', () => {
  values.set(v2, '{"foryou":{"venue":["ICRA","RSS"]}}');
  const preferences = filterLoad();
  const applied = filterState('foryou', preferences, catalog);
  const pool = [paper('fold', { venue: 'ICRA 2025' })];
  const draft = { ...applied, venueIds: ['CoRL'] };
  expect(filterChoices(pool, draft, 'foryou', catalog).matchingCount).toBe(0);
  expect(filterState('foryou', preferences, catalog)).toEqual(applied);
  expect(setItem).not.toHaveBeenCalled();
  const next = setFilters('foryou', { ...applied, venueIds: ['ICRA'] }, preferences, catalog);
  expect(next.foryou.venueIds).toEqual(['ICRA']);
  expect(filterLoad().foryou).toEqual(next.foryou);
  expect(setItem.mock.calls.map(([key]) => key)).toEqual([v2]);
});

test('keeps feed and Search interests in memory while reloading venue and year', () => {
  let preferences = filterLoad();
  const draft: FiltersDraft = { interestIds: ['Origami'], venueIds: ['RSS'], year: { mode: 'since', since: 2025 } };
  preferences = setFilters('following', draft, preferences, catalog);
  preferences = setFilters('search', { ...draft, show: 'read', listIds: ['to-read'] }, preferences, catalog);
  expect(filterState('following', preferences, catalog).interestIds).toEqual(['Folds']);
  expect(filterState('search', preferences, catalog).show).toBe('read');
  expect(filterLoad().following).toEqual({ ...draft, interestIds: [] });
  expect(filterLoad().search).toEqual({ ...draft, interestIds: [], show: 'all', listIds: [] });
});

test('applies interest changes to the selected list and keeps its membership stamps', () => {
  const key = 'sx-preview-scholar_list_meta_v1';
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2001-03-01T00:00:00Z'));
  values.set(key, JSON.stringify({ Models: { created: stamp, at: stamp, added: { fold: stamp } } }));
  const preferences = filterLoad();
  expect(filterState('list', preferences, catalog, 'Models').interestIds).toEqual(['Folds']);
  setFilters('list', { ...empty, interestIds: ['Shapes'] }, preferences, catalog, 'Models');
  const reloaded = filterLoad();
  expect(filterState('list', reloaded, catalog, 'Models').interestIds).toEqual(['Shapes']);
  expect(filterState('list', reloaded, catalog, 'To read').interestIds).toEqual([]);
  expect(JSON.parse(values.get(key) ?? '{}')).toMatchObject({ Models: { created: stamp, added: { fold: stamp } } });
});

test('a newer list definition takes precedence over an older local interest', () => {
  values.set('sx-preview-scholar_list_meta_v1', '{"Models":{"at":"2001-01-01","interest":"Shapes"}}');
  expect(filterState('list', filterLoad(), catalog, 'list-models').interestIds).toEqual(['Folds']);
});

test('loads the four device sort preferences with their classic defaults and keys', () => {
  expect((['foryou', 'following', 'list', 'search'] as const).map(sortLoad)).toEqual(['best', 'new', 'new', 'best']);
  values.set('sx-preview-scholar_feed_sort_v1', 'new');
  values.set('sx-preview-scholar_following_sort_v1', 'bogus');
  expect(sortLoad('foryou')).toBe('new');
  expect(sortLoad('following')).toBe('new');
  sortSet('following', 'latest');
  sortSet('list', 'best');
  sortSet('search', 'new');
  expect(setItem.mock.calls).toEqual([
    ['sx-preview-scholar_following_sort_v1', 'latest'], ['sx-preview-scholar_listpage_sort_v1', 'best'],
    ['sx-preview-scholar_search_sort_v1', 'new'],
  ]);
  expect(sortLoad('list')).toBe('best');
});
