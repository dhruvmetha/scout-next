import { expect, test, vi } from 'vitest';
import { loadCatalog, type Catalog } from '../../src/data/catalog';
import { sortLoad, sortSet } from '../../src/data/filters';
import { fixtureGit } from '../../src/data/fixture-git';
import { openFixtureLibrary } from '../../src/data/library';
import {
  directoryGroups, directoryOrderLoad, directoryOrderSet, directoryPapers, directorySortLoad, directorySortSet,
} from '../../src/data/list-directory';
import { storageName } from '../../src/platform/identity';

const at = '2001-02-03T12:00:00Z';
const empty: Catalog = { head: 'fixture', people: [], interests: [], lists: {}, papers: [] };

test('lists-directory-empty keeps the owner review entry and distinguishes locked notes', () => {
  expect(directoryGroups(empty)).toEqual([]);
  expect(directoryGroups(empty, { owner: true })).toMatchObject([
    { label: 'Reading list', paperIds: [] },
    { label: 'To review', paperIds: [] },
  ]);
  const catalog = { ...empty, papers: [{ id: 'fold', title: 'Folded foil' }] };
  expect(directoryGroups(catalog, { owner: true, notes: 'locked' }).find(group => group.key === 'noted'))
    .toMatchObject({ label: 'Notes & highlights', paperIds: [], locked: true });
  expect(directoryGroups(catalog, { owner: true, notes: { papers: {} } }).some(group => group.key === 'noted'))
    .toBe(false);
});

test('lists-directory-order uses authorized upload and reading summaries', () => {
  const catalog: Catalog = { ...empty, papers: [
    { id: 'fold', title: 'Folded foil' },
    { id: 'cut', title: 'Cut paper' },
    { id: 'read', title: 'Read paper', is_read: 'true' },
  ] };
  const summaries = {
    owner: true,
    uploads: {
      'up-010203040506': { title: 'Paper kite', added: at, toRead: true, read: true },
      'up-badbadbadbad': { deleted: true },
    },
    reading: {
      fold: { pos: 3, at: '2001-01-01T12:00:00Z' },
      cut: { pos: 2, at },
      read: { pos: 3, at },
      'up-010203040506': { pos: 3, at },
    },
    notes: { papers: { fold: { d: 1 }, cut: { h: 0 } } },
  };
  const groups = directoryGroups(catalog, summaries);
  expect(groups.map(({ label, paperIds }) => [label, paperIds])).toEqual([
    ['Reading list', ['up-010203040506']], ['Read', ['up-010203040506', 'read']],
    ['To review', ['up-010203040506']], ['In progress', ['cut', 'fold']],
    ['Notes & highlights', ['fold']], ['All papers', ['cut', 'fold', 'read']],
  ]);
  expect(directoryGroups(catalog, { ...summaries, owner: false }).map(group => group.key)).toEqual(['read', 'all']);
});

test('lists-directory-order omits pending uploads from Reading list and personal lists', () => {
  const id = 'up-010203040506';
  const catalog = { ...empty, lists: {
    folds: { name: 'Folds', names: ['Folds'], created: at, at, interest: null, deleted: false },
  } };
  const owner = {
    owner: true,
    uploads: { [id]: { title: 'Paper kite', added: at, toRead: true, lists: { Folds: { on: true, at, listId: 'folds' } } } },
  };
  expect(directoryGroups(catalog, owner).map(({ label, paperIds }) => [label, paperIds])).toEqual([
    ['Reading list', [id]], ['Folds', [id]], ['To review', [id]],
  ]);
  const pending = { ...owner, pendingUploadRemovals: new Set([id]) };
  expect(directoryGroups(catalog, pending).map(({ label, paperIds }) => [label, paperIds])).toEqual([
    ['Reading list', []], ['Folds', []], ['To review', [id]],
  ]);
});

test('lists-directory-order drops stale upload memberships only from gone legacy lists', () => {
  const id = 'up-010203040506';
  const catalog = { ...empty, lists: {
    live: { name: 'Live', names: ['Live'], created: at, at, interest: null, deleted: false },
  } };
  const summaries = {
    owner: true,
    lists: { Legacy: { created: at } },
    listEvidence: { Legacy: { filled: true, gone: true }, Live: { filled: true, gone: true } },
    uploads: { [id]: { title: 'Paper kite', added: at, lists: { Legacy: { on: true, at }, Live: { on: true, at } } } },
  };
  expect(directoryGroups(catalog, summaries).map(({ label, paperIds }) => [label, paperIds])).toEqual([
    ['Reading list', []], ['Legacy', []], ['Live', [id]], ['To review', [id]],
  ]);
});

test('lists-directory-order keeps definition keys separate from legacy names', () => {
  const catalog = { ...empty, lists: {
    folds: { name: 'Folds', names: ['Folds'], created: at, at, interest: null, deleted: false },
  }, papers: [{ id: 'fold', title: 'Folded foil', user_lists: 'folds' }] };
  const lists = directoryGroups(catalog).filter(group => group.section === 'lists');
  expect(lists.map(group => group.label)).toEqual(['folds', 'Folds']);
  expect(new Set(lists.map(group => group.key)).size).toBe(2);
});

test('lists-directory-sort keeps the first legacy creation date for the visit', () => {
  const fold = { id: 'fold', title: 'Folded foil', user_lists: 'Folds', date_found: '2001-01-02' };
  const cuts = { id: 'cut', title: 'Cut paper', user_lists: 'Cuts', date_found: '2001-01-01' };
  const older = { id: 'old', title: 'Old folds', user_lists: 'Folds', date_found: '2000-01-01' };
  const firstVisit = directoryGroups({ ...empty, papers: [fold, cuts] });
  const firstSeen = new Map(firstVisit.flatMap(({ label, created }) => created === undefined ? [] : [[label, created]]));
  expect(directoryGroups({ ...empty, papers: [older, fold, cuts] }, { firstSeen }).map(group => group.label))
    .toEqual(['Cuts', 'Folds', 'Saved', 'All papers']);
});

test('lists-directory-sort persists directory names and keeps the personal-list paper preference separate', () => {
  const entries = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value) });
  try {
    expect(directorySortLoad()).toEqual({ by: 'created', dir: 'asc' });
    expect(directoryOrderLoad()).toBe('best');
    expect(directorySortSet({ by: 'updated' })).toEqual({ by: 'updated', dir: 'desc' });
    expect(directorySortSet({ dir: 'asc' })).toEqual({ by: 'updated', dir: 'asc' });
    expect(directorySortSet({ by: 'updated' })).toEqual({ by: 'updated', dir: 'asc' });
    expect(directorySortSet({ by: 'created' })).toEqual({ by: 'created', dir: 'desc' });
    expect(directorySortSet({ by: 'name' })).toEqual({ by: 'name', dir: 'asc' });
    expect(directorySortSet({ by: 'updated', dir: 'asc' })).toEqual({ by: 'updated', dir: 'asc' });
    expect(entries.get(storageName('scholar_list_sort'))).toBe('{"by":"updated","dir":"asc"}');
    expect(directorySortLoad()).toEqual({ by: 'updated', dir: 'asc' });
    sortSet('list', 'best');
    directoryOrderSet('latest');
    expect(entries.get(storageName('scholar_list_order'))).toBe('published');
    expect(directoryOrderLoad()).toBe('latest');
    directoryOrderSet('new');
    expect(entries.get(storageName('scholar_list_order'))).toBe('added');
    expect(directoryOrderLoad()).toBe('new');
    expect(sortLoad('list')).toBe('best');
  } finally {
    vi.unstubAllGlobals();
  }
});

test('lists-week-and-top puts the strongest selected interest first within Best', () => {
  const catalog: Catalog = { ...empty,
    interests: [
      { interest_name: 'Folds', status: 'confirmed', relevance_mapping: 'definitely', aliases: 'Creases' },
      { interest_name: 'Shapes', status: 'confirmed', relevance_mapping: 'definitely' },
    ],
    papers: [
      { id: 'weak', title: 'Folded shapes', machine_strengths: 'Creases=touches|Shapes=about',
        residual_score: '1', date_found: '2001-02-03' },
      { id: 'strong', title: 'Folded foil', machine_strengths: 'Folds=about', date_found: '2000-01-01' },
      { id: 'new', title: 'Cut paper', relevance_tier: 'probably', date_found: '2001-02-03' },
    ],
  };
  expect(directoryPapers(catalog, { kind: 'top' }).ids).toEqual(['weak', 'strong']);
  expect(directoryPapers(catalog, { kind: 'top' }, { interestIds: ['Creases'] }).ids).toEqual(['strong', 'weak']);
  const route = { kind: 'interest', name: 'Creases' } as const;
  expect(directoryPapers(catalog, route).ids).toEqual(['weak', 'strong']);
  expect(directoryPapers(catalog, route, { interestIds: ['Creases'] }).ids).toEqual(['strong', 'weak']);
});

test('lists-interest-directory leaves a blank route name unmatched', () => {
  const catalog = { ...empty, interests: [{ interest_name: 'Folds', status: 'confirmed', aliases: 'Creases| ' }],
    papers: [{ id: 'fold', title: 'Folded foil', matched_interests: 'Folds' }] };
  expect(directoryPapers(catalog, { kind: 'interest', name: ' ' })).toMatchObject({ title: '', ids: [] });
});

test('lists-directory-tools Latest ties by discovery within the same publication month', () => {
  const catalog = { ...empty, papers: [
    { id: 'early-found', title: 'Folded foil', venue: 'ICRA', publishing_date: 'Jan 28, 2001', date_found: '2001-01-20' },
    { id: 'late-found', title: 'Cut foil', venue: 'ICRA', publishing_date: '1 January 2001', date_found: '2001-02-01' },
  ] };
  expect(directoryPapers(catalog, { kind: 'venue', name: 'ICRA' }, { sort: 'latest' }).ids)
    .toEqual(['late-found', 'early-found']);
});

test('people-hidden-topics renames a loaded group without changing the filtered order', async () => {
  const groupFile = 'groups_database.csv';
  const stateFile = 'papers_state.csv';
  const files = {
    'papers_database.csv': [
      'id,title,venue,relevance_tier,source_mode,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url',
      'weak,Cut foil,ICRA 2001,probably,,,,,,Fixed topic,',
      'strong,Folded foil,ICRA 2001,definitely,email+web,,,fixture-inbox,,Fixed topic,',
      'other,Paper kite,ICRA 2001,definitely,,,,,,Fixed topic,',
    ].join('\n') + '\n',
    [stateFile]: 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed\n'
      + 'strong,,,,,Early label,,,,,,,\nother,,,,,Early label,,,,,,,\n',
    'interests_database.csv': 'interest_name,status\n',
    [groupFile]: 'group_name|status|description|opaque\nEarly label|confirmed|Paper models|"keep|intact"\n',
  };
  const route = { kind: 'venue' as const, name: 'ICRA' };
  const options = { query: 'foil icra' };
  const before = await loadCatalog(openFixtureLibrary(fixtureGit(files)));
  const after = await loadCatalog(openFixtureLibrary(fixtureGit({
    ...files,
    [stateFile]: files[stateFile].replaceAll('Early label', 'Foil'),
    [groupFile]: files[groupFile].replace('Early label', 'Foil'),
  })));
  const ordered = directoryPapers(before, route, options).ids;
  expect(ordered).toEqual(['strong', 'weak']);
  expect(directoryPapers(after, route, options).ids).toEqual(ordered);
  expect(after.groups).toEqual([{ group_name: 'Foil', status: 'confirmed', description: 'Paper models', opaque: 'keep|intact' }]);
  expect(after.papers.find(paper => paper.id === 'strong')).toMatchObject({
    source_mode: 'email+web', source_ref: 'fixture-inbox', theme_groups: 'Foil', machine_topics: 'Fixed topic', venue: 'ICRA 2001',
  });
});
