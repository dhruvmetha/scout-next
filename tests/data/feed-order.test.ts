import { afterEach, expect, it, vi } from 'vitest';
import { loadCatalog, type Catalog, type Paper } from '../../src/data/catalog';
import { feedPool, followMarks, orderedFeedIds, tastePromote } from '../../src/data/feed';
import { fixtureGit } from '../../src/data/fixture-git';
import { openFixtureLibrary } from '../../src/data/library';
import { dynamicRelevance, releaseDay, scoreParts } from '../../src/data/ranking';
import { orderCases } from '../parity/order-cases';

it.each(orderCases.filter(({ screen }) => screen === 'foryou' || screen === 'following'))('$name', async (run) => {
  const { files, screen, sort, filters, classicIds } = run;
  if (screen !== 'foryou' && screen !== 'following') throw new Error('Expected a feed case');
  const catalog = await loadCatalog(openFixtureLibrary(fixtureGit(files)));
  const pool = feedPool(catalog, screen);
  // Task 5 supplies the predicate in the app. These are the two narrowed fixture pools.
  const filtered = filters.interest ? pool.filter(paper => paper.matched_interests === 'Paper models')
    : filters.venue ? pool.filter(paper => paper.venue === 'CoRL 2026') : pool;
  expect(orderedFeedIds(filtered, catalog, screen, sort, filters.interest ?? [], undefined)).toEqual(classicIds);
});

const models = { interest_name: 'Models', status: 'confirmed', relevance_mapping: 'definitely', aliases: 'Old models' };
const structures = { interest_name: 'Structures', status: 'confirmed', relevance_mapping: 'probably' };
const person = { display_name: 'Mira Example', aliases: 'M. Example', status: 'confirmed', date_updated: '2001-12-01' };

function library(...papers: Paper[]): Catalog {
  return { head: 'fixture', papers, interests: [models, structures], people: [person], lists: {} };
}

it('uses the owner strength under the renamed interest and defaults an unrated match to partly', () => {
  const override = { id: 'override', title: 'Overridden model', machine_strengths: 'Old models=about',
    match_strengths: 'Old models=about|Models=touches', matched_interests: 'OLD MODELS' };
  const unrated = { id: 'unrated', title: 'Unrated model', matched_interests: 'Old models' };
  const catalog = library(override, unrated);
  const pool = feedPool(catalog, 'foryou');
  expect(orderedFeedIds(pool, catalog, 'foryou', 'best', ['Models'], undefined)).toEqual(['unrated', 'override']);
  expect(scoreParts(override, catalog).matches).toEqual([
    { name: 'Models', level: 'definitely', strength: 'touches', value: 0.75, rated: true },
  ]);
  expect(scoreParts(unrated, catalog)).toMatchObject({
    matches: [{ name: 'Models', level: 'definitely', strength: 'partly', rated: false }], score: 1.8,
  });
});

it('puts the strongest selected match before the overall Best score', () => {
  const catalog = library(
    { id: 'core', title: 'Core model', machine_strengths: 'Models=about|Structures=partly' },
    { id: 'related', title: 'Related structure', machine_strengths: 'Structures=about' },
  );
  expect(orderedFeedIds(catalog.papers, catalog, 'foryou', 'best', ['Structures'], undefined)).toEqual(['related', 'core']);
});

it('falls back to the stored tier in Best when there are no confirmed matches', () => {
  const stored = { id: 'tier', title: 'Stored tier', authors: 'Mira Example', relevance_tier: 'definitely', residual_score: '-1' };
  const catalog = library(
    { id: 'matched', title: 'Matched structure', authors: 'Mira Example', matched_interests: 'Structures' }, stored,
  );
  expect(orderedFeedIds(feedPool(catalog, 'following'), catalog, 'following', 'best', [], undefined))
    .toEqual(['tier', 'matched']);
  expect(dynamicRelevance(stored, catalog)).toBe('definitely');
});

it('keeps survey papers and excludes read, liked, gone and owner-removed matches', () => {
  const paper = { title: 'Sample model', matched_interests: 'Models' };
  const catalog = library(
    { ...paper, id: 'survey', user_lists: 'Starting set' },
    { ...paper, id: 'read', is_read: 'true' },
    { ...paper, id: 'starred', is_starred: 'true' },
    { ...paper, id: 'saved', user_lists: 'Field notes' },
    { ...paper, id: 'gone', _goneRemote: 'true' },
    { ...paper, id: 'unmatched', match_strengths: 'Models=none' },
  );
  expect(feedPool(catalog, 'foryou').map(({ id }) => id)).toEqual(['survey']);
});

it.each<{ label: string; fields: Record<string, string>; day: string | null }>([
  { label: 'an undated paper', fields: {}, day: null },
  { label: 'a bare year', fields: { publishing_date: '2001' }, day: '2001-07-01' },
  { label: 'a future venue month', fields: { publishing_date: 'Mar 2001', date_found: '2001-02-04' }, day: '2001-02-04' },
  { label: 'an arXiv month inside a bare year', fields: {
    publishing_date: '2001', url: 'https://arxiv.org/abs/cs/0102999v2', date_found: '2001-03-02',
  }, day: '2001-02-15' },
])('estimates the release for $label', ({ fields, day }) => {
  const paper = { id: 'date', title: 'Dated model', ...fields };
  expect(releaseDay(paper)).toBe(day === null ? null : Date.parse(day) / 86_400_000);
});

it('uses score after the discovery, release and arXiv ties in For you Recently added', () => {
  const date_found = '2001-02-03';
  const catalog = library(
    { id: 'a-model', title: 'Unrated model', matched_interests: 'Models', date_found },
    { id: 'z-model', title: 'Strong model', machine_strengths: 'Models=about', date_found },
  );
  expect(orderedFeedIds(catalog.papers, catalog, 'foryou', 'new', [], undefined)).toEqual(['z-model', 'a-model']);
});

it('marks a followed alias outside Following only on or after the follow day', () => {
  const paper = { id: 'alias', title: 'Alias model', authors: 'Robin Sample; M. Example Jr. and Jules Sample' };
  const catalog = library(paper);
  expect(followMarks({ ...paper, date_found: '2001-11-30' }, catalog)).toBeNull();
  expect(followMarks({ ...paper, date_found: '2001-12-01' }, catalog)).toEqual(new Set(['m example']));
});

const now = '2001-02-03T00:00:00Z';
const neutral = library(
  { id: 'a-model', title: 'Alpha model', authors: 'Mira Example', matched_interests: 'Models' },
  { id: 'z-model', title: 'Zeta model', authors: 'Mira Example', matched_interests: 'Models' },
);
const prepared = { ...neutral, taste: { generated_at: now, scores: new Map([['z-model', 0.5]]) } };

afterEach(() => { vi.restoreAllMocks(); });

it.each([
  { screen: 'foryou', sort: 'best', ids: ['z-model', 'a-model'] },
  { screen: 'foryou', sort: 'latest', ids: ['a-model', 'z-model'] },
  { screen: 'foryou', sort: 'new', ids: ['a-model', 'z-model'] },
  { screen: 'following', sort: 'best', ids: ['a-model', 'z-model'] },
  { screen: 'following', sort: 'latest', ids: ['a-model', 'z-model'] },
  { screen: 'following', sort: 'new', ids: ['a-model', 'z-model'] },
] as const)('applies prepared taste for $screen $sort only where allowed', ({ screen, sort, ids }) => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
  const pool = feedPool(prepared, screen);
  expect(orderedFeedIds(pool, prepared, screen, sort, [], prepared.taste)).toEqual(ids);
});

it('preserves the order until a held press settles or is cancelled', () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
  const { signal } = new AbortController();
  const press = { unresolved: true };
  const held = tastePromote(prepared, prepared, signal, !press.unresolved, undefined);
  expect(orderedFeedIds(prepared.papers, prepared, 'foryou', 'best', [], held)).toEqual(['a-model', 'z-model']);
  press.unresolved = false;
  const settled = tastePromote(prepared, prepared, signal, !press.unresolved, held);
  expect(orderedFeedIds(prepared.papers, prepared, 'foryou', 'best', [], settled)).toEqual(['z-model', 'a-model']);
});

it('discards taste prepared for a superseded catalog even at the same head', () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
  const { signal } = new AbortController();
  const active = tastePromote(neutral, prepared, signal, true, undefined);
  expect(active).toBeUndefined();
  expect(orderedFeedIds(neutral.papers, neutral, 'foryou', 'best', [], active)).toEqual(['a-model', 'z-model']);
});

it('discards taste prepared by an ended session', () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
  const session = new AbortController();
  session.abort();
  const active = tastePromote(prepared, prepared, session.signal, true, undefined);
  expect(orderedFeedIds(prepared.papers, prepared, 'foryou', 'best', [], active)).toEqual(['a-model', 'z-model']);
});

it('uses neutral Best when the promoted taste expires', () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2001-02-06T00:00:00Z'));
  expect(orderedFeedIds(prepared.papers, prepared, 'foryou', 'best', [], prepared.taste)).toEqual(['a-model', 'z-model']);
});
