import { expect, it } from 'vitest';
import { loadCatalog, type Catalog } from '../../src/data/catalog';
import type { FiltersDraft } from '../../src/data/filters';
import { fixtureGit } from '../../src/data/fixture-git';
import { isRecord } from '../../src/data/json';
import { openFixtureLibrary } from '../../src/data/library';
import { listMemberIds } from '../../src/data/list-order';
import { orderCases } from '../parity/order-cases';

const unfiltered: FiltersDraft = { interestIds: [], venueIds: [], year: { mode: 'any' } };

it.each(orderCases.filter(run => run.screen === 'list'))('$name', async (run) => {
  const catalog = await loadCatalog(openFixtureLibrary(fixtureGit(run.files)));
  const { listName, sort, filters, preferences, classicIds } = run;
  const meta: unknown = JSON.parse(preferences.scholar_list_meta_v1 ?? '{}');
  const entry = isRecord(meta) ? meta[listName] : undefined;
  const addedAt = isRecord(entry) && isRecord(entry.added) ? entry.added : {};
  const applied = { ...unfiltered, interestIds: filters.interest ?? [], venueIds: filters.venue ?? [] };
  // Task 1 captures classicIds up to Feed.split, with a suggestion after the boundary.
  expect(listMemberIds(catalog, listName, sort, applied, addedAt)).toEqual(classicIds);
});

it('breaks equal membership and discovery times by ID', () => {
  const row = { title: 'Folded shapes', user_lists: 'Models', date_found: '2001-01-01' };
  const catalog: Catalog = {
    head: 'fixture', papers: [{ ...row, id: 'z-fold' }, { ...row, id: 'a-fold' }],
    interests: [], people: [], lists: {},
  };
  const at = '2001-02-01T00:00:00Z';
  expect(listMemberIds(catalog, 'Models', 'new', unfiltered, { 'a-fold': at, 'z-fold': at }))
    .toEqual(['a-fold', 'z-fold']);
});

it.each([
  { label: 'resolves a renamed list and its saved memberships', deleted: false, ids: ['new-fold', 'old-fold'] },
  { label: 'returns no members for a deleted list', deleted: true, ids: [] },
])('$label', ({ deleted, ids }) => {
  const at = '2001-01-01T00:00:00Z';
  const catalog: Catalog = {
    head: 'fixture',
    papers: [
      { id: 'old-fold', title: 'Folded stars', user_lists: 'Old models' },
      { id: 'new-fold', title: 'Folded moons', user_lists: 'Models' },
    ],
    interests: [], people: [],
    lists: { 'list-example': { name: 'Models', names: ['Old models', 'Models'], created: at, at, interest: null, deleted } },
  };
  expect(listMemberIds(catalog, 'Old models', 'new', unfiltered, {})).toEqual(ids);
});

it('returns no members for an empty list even with a stale membership stamp', () => {
  const at = '2001-01-01T00:00:00Z';
  const catalog: Catalog = {
    head: 'fixture', papers: [{ id: 'fold', title: 'Folded shapes', user_lists: 'Models' }],
    interests: [], people: [],
    lists: { 'list-example': { name: 'Notes', names: ['Notes'], created: at, at, interest: null, deleted: false } },
  };
  expect(listMemberIds(catalog, 'Notes', 'new', unfiltered, { fold: at })).toEqual([]);
});

it('applies list filters to the Reading list under its stored name', () => {
  const catalog: Catalog = {
    head: 'fixture', interests: [], people: [], lists: {},
    papers: [
      { id: 'fold', title: 'Folded shapes', user_lists: 'To read', venue: 'CoRL 2026', is_read: 'true' },
      { id: 'cut', title: 'Cut shapes', user_lists: 'To read', venue: 'ICRA 2026' },
      { id: 'hidden', title: 'Hidden shapes', user_lists: 'To read', venue: 'CoRL 2026', is_hidden: 'true' },
    ],
  };
  const filters = { ...unfiltered, venueIds: ['CoRL'] };
  expect(listMemberIds(catalog, 'To read', 'new', filters, {})).toEqual(['fold']);
});
