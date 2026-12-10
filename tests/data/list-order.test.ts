import { expect, it } from 'vitest';
import { loadCatalog, type Catalog } from '../../src/data/catalog';
import type { FiltersDraft } from '../../src/data/filters';
import { fixtureGit } from '../../src/data/fixture-git';
import { isRecord } from '../../src/data/json';
import { openFixtureLibrary } from '../../src/data/library';
import { listMemberIds, nearestListId, personalListOrder } from '../../src/data/list-order';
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

it('lists-suggestions keeps the unfiltered seeds and ranks by provenance, overlap, position and pool order', () => {
  const matched_interests = 'Origami';
  const catalog: Catalog = {
    head: 'fixture', people: [], lists: {},
    interests: [{ interest_name: matched_interests, status: 'confirmed', relevance_mapping: 'definitely' }],
    papers: [
      { id: 'seed-a', title: 'Lattices', authors: 'Mira Example', user_lists: 'Models', venue: 'CoRL 2026' },
      { id: 'seed-b', title: 'Gussets', authors: 'Tess Sample', user_lists: 'Models', venue: 'ICRA 2026' },
      { id: 'overlap', title: 'Hinges', authors: 'Mira Example and Tess Sample' },
      { id: 'first', title: 'Fittings', authors: 'Tess Sample', headline: 'Gussets' },
      { id: 'lower', title: 'Sockets', authors: 'Mira Example' },
      { id: 'z-near', title: 'Triangles', source_ref: 'quickread:fixture:near:seed-a' },
      { id: 'a-star', title: 'Pentagons', source_ref: 'quickread:fixture:star:seed-b' },
      { id: 'omit', title: 'Hexagons', source_ref: 'quickread:fixture:near:seed-a' },
    ].map(paper => ({ matched_interests, venue: 'CoRL 2026', ...paper })),
  };
  const filters = { ...unfiltered, venueIds: ['CoRL'] };
  expect(personalListOrder(catalog, 'Models', 'best', filters, {}, ['omit'])).toEqual({
    memberIds: ['seed-a'], suggestionIds: ['a-star', 'z-near', 'overlap', 'first', 'lower'],
  });
});

it('daily-swipe keeps a captured stable list ID across a replacement ranking', () => {
  const at = '2001-02-01T00:00:00Z';
  const catalog: Catalog = {
    head: 'fixture', interests: [], people: [],
    papers: [
      { id: 'seed', title: 'Bays', user_lists: 'Newer|Old name|Starting set' },
      { id: 'candidate', title: 'Dunes', source_ref: 'quickread:fixture:star:seed' },
    ],
    lists: {
      'list-new': { name: 'Newer', names: ['Newer'], created: at, at, interest: null, deleted: false },
      'list-old': { name: 'Older', names: ['Old name', 'Older'], created: '2001-01-01T00:00:00Z', at, interest: null, deleted: false },
    },
  };
  const press = { listId: nearestListId(catalog, 'candidate') };
  const next = { ...catalog, papers: catalog.papers.map(paper => paper.id === 'seed' ? { ...paper, user_lists: 'Newer' } : paper) };
  expect(nearestListId(next, 'candidate')).toBe('list-new');
  expect(press.listId).toBe('list-old');
});

it('daily-swipe falls back to Reading list for a match in machine, deleted or hidden lists only', () => {
  const at = '2001-02-01T00:00:00Z';
  const catalog: Catalog = {
    head: 'fixture', interests: [], people: [],
    papers: [
      { id: 'seed', title: 'Bays', authors: 'Tess Sample', user_lists: 'Starting set|Deleted' },
      { id: 'hidden', title: 'Dunes', authors: 'Tess Sample', user_lists: 'Hidden', is_hidden: 'true' },
      { id: 'candidate', title: 'Ridges', authors: 'Tess Sample' },
    ],
    lists: { 'list-deleted': { name: 'Deleted', names: ['Deleted'], created: at, at, interest: null, deleted: true } },
  };
  expect(nearestListId(catalog, 'candidate')).toBe('to-read');
});

it('keeps a paper outside the Daily top ten as a list suggestion', () => {
  const catalog: Catalog = {
    head: 'fixture', people: [], lists: {},
    interests: [{ interest_name: 'Origami', status: 'confirmed', relevance_mapping: 'definitely' }],
    papers: [
      { id: 'seed', title: 'Spring clasps', authors: 'Mira Example', user_lists: 'Models' },
      ...Array.from({ length: 10 }, (_, index) => ({
        id: `passed-${String(index)}`, title: `Cardboard ${String(index)}`, authors: 'Mira Example', is_passed: 'true',
      })),
      { id: 'candidate', title: 'Clasps for belts', matched_interests: 'Origami' },
    ],
  };
  expect(personalListOrder(catalog, 'Models', 'new', unfiltered, {}).suggestionIds).toEqual(['candidate']);
  expect(nearestListId(catalog, 'candidate')).toBe('to-read');
});

it('daily-swipe prefers more related seeds even for a newer legacy list', () => {
  const catalog: Catalog = {
    head: 'fixture', people: [], interests: [], lists: {},
    papers: [
      { id: 'older', title: 'Spring clasps', authors: 'Mira Example', user_lists: 'Older', date_found: '2001-01-01' },
      { id: 'new-a', title: 'Paper squares', authors: 'Mira Example', user_lists: 'Newer', date_found: '2001-02-01' },
      { id: 'new-b', title: 'Folded forms', authors: 'Tess Sample', user_lists: 'Newer' },
      { id: 'candidate', title: 'Fasteners', authors: 'Mira Example and Tess Sample' },
    ],
  };
  expect(nearestListId(catalog, 'candidate')).toBe('legacy:Newer');
});
