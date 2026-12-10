import { expect, it } from 'vitest';
import { loadCatalog, type Catalog, type Paper } from '../../src/data/catalog';
import type { FiltersDraft } from '../../src/data/filters';
import { fixtureGit } from '../../src/data/fixture-git';
import { openFixtureLibrary } from '../../src/data/library';
import { highlightTokens, parseSearchTerms, searchCatalog } from '../../src/data/search';
import { orderCases } from '../parity/order-cases';

const filters: FiltersDraft = { interestIds: [], venueIds: [], year: { mode: 'any' } };
const models = { interest_name: 'Models', status: 'confirmed', relevance_mapping: 'definitely', aliases: 'Old models' };
const catalog = (...papers: Paper[]): Catalog => ({ head: 'fixture', papers, interests: [models], people: [], lists: {} });

it.each(orderCases.filter(({ screen }) => screen === 'search'))('$name', async (run) => {
  const library = await loadCatalog(openFixtureLibrary(fixtureGit(run.files)));
  const { ids } = searchCatalog(library, run.query, 'all', run.sort, {
    ...filters, interestIds: run.filters.interest ?? [], venueIds: run.filters.venue ?? [], show: run.filters.show ?? 'all',
  });
  // classic-order.spec.ts checks the same Classic arrays against r49 in both browsers.
  if (run.nextIds) {
    expect(ids).not.toEqual(run.classicIds);
    expect(ids).toEqual(run.nextIds);
  } else {
    expect(ids).toEqual(run.classicIds);
  }
});

it('keeps escaped quotes and qualifier-looking text inside a phrase, and deduplicates terms', () => {
  const library = catalog({ id: 'model', title: 'A model', headline: 'The "joint" author:example', authors: 'Mira Sample' });
  const query = String.raw`headline:"the \"joint\" author:example" by:Mira AUTHORS:mira model MODEL`;
  expect(parseSearchTerms(query).map(({ field, text }) => [field, text])).toEqual([
    ['title', 'the "joint" author:example'], ['author', 'Mira'], [null, 'model'],
  ]);
  expect(searchCatalog(library, query, 'all', 'best', filters).ids).toEqual(['model']);
});

it('applies All and Any to both phrases and individual words', () => {
  const library = catalog(
    { id: 'both', title: 'A paper model kit' },
    { id: 'word', title: 'A model for a paper kit' },
    { id: 'phrase', title: 'A paper model' },
  );
  expect(searchCatalog(library, '"paper model" kit', 'all', 'best', filters).ids).toEqual(['both']);
  expect(searchCatalog(library, '"paper model" kit', 'any', 'best', filters).ids).toEqual(['both', 'phrase', 'word']);
});

it.each([
  'in:"CoRL 2002"', 'year:2002', 'interests:Models', 'abstract:folding', 'summary:shapes',
])('restricts %s to its Classic field', (query) => {
  const library = catalog(
    { id: 'title', title: 'CoRL 2002 Models folding shapes', date_found: '2002-01-01', publishing_date: '2200-01 2002' },
    { id: 'field', title: 'Paper stars', venue: 'Conference on Robot Learning', publishing_date: 'Dec 2002',
      matched_interests: 'Old models', abstract: 'On folding', summary: 'On shapes' },
  );
  expect(searchCatalog(library, query, 'all', 'best', filters).ids).toEqual(['field']);
});

it('ranks takeaway, authors, venue and body matches in design order', () => {
  const library = catalog(
    { id: 'a-notes', title: 'Paper shapes', user_notes: 'Orbit' },
    { id: 'b-abstract', title: 'Paper shapes', abstract: 'Orbit' },
    { id: 'c-summary', title: 'Paper shapes', summary: 'Orbit' },
    { id: 'd-venue', title: 'Paper shapes', venue: 'Orbit' },
    { id: 'e-author', title: 'Paper shapes', authors: 'Pat Orbit' },
    { id: 'f-takeaway', title: 'Paper shapes', headline: 'Orbit' },
  );
  expect(searchCatalog(library, 'orbit', 'all', 'best', filters).ids)
    .toEqual(['f-takeaway', 'e-author', 'd-venue', 'a-notes', 'b-abstract', 'c-summary']);
});

it('keeps selected-interest strength ahead of a non-exact title word match', () => {
  const library = catalog(
    { id: 'title', title: 'Orbit shapes', machine_strengths: 'Models=partly' },
    { id: 'takeaway', title: 'Shapes', headline: 'Orbit', machine_strengths: 'Models=about' },
  );
  expect(searchCatalog(library, 'orbit', 'all', 'best', { ...filters, interestIds: ['Old models'] }).ids)
    .toEqual(['takeaway', 'title']);
});

it('normalizes case and whitespace when promoting an exact pasted title', () => {
  const library = catalog(
    { id: 'title', title: 'Title: Orbit  shapes' },
    { id: 'newer', title: 'Orbit shapes in motion', date_found: '2002-01-01' },
  );
  expect(searchCatalog(library, '  TITLE: ORBIT\tshapes  ', 'all', 'best', filters).ids).toEqual(['title', 'newer']);
});

it('counts word matches before intersecting read state and list membership', () => {
  const library = catalog(
    { id: 'saved', title: 'Orbit shapes', user_lists: 'To read' },
    { id: 'read', title: 'Orbit rings', user_lists: 'To read', is_read: 'true' },
    { id: 'unsaved', title: 'Orbit trails' },
    { id: 'other', title: 'Paper shapes' },
  );
  const result = searchCatalog(library, 'orbit', 'all', 'best', { ...filters, show: 'unread', listIds: ['to-read'] });
  expect(result).toMatchObject({ total: 3, ids: ['saved'] });
  expect(result.wordMatches.map(({ id }) => id)).toEqual(['saved', 'read', 'unsaved']);
});

it('returns the full ordered sequence beyond the first page', () => {
  const ids = Array.from({ length: 31 }, (_, i) => `paper-${String(i).padStart(2, '0')}`);
  const library = catalog(...ids.map(id => ({ id, title: 'Orbit shapes' })).reverse());
  expect(searchCatalog(library, 'orbit', 'all', 'best', filters).ids).toEqual(ids);
});

it('uses quality, release and then ID in Best, and arXiv numbers in chronological ties', () => {
  const date_found = '2007-12-01';
  const library = catalog(
    { id: 'a', title: 'Paper stars', date_found, arxiv_id: '0710.90001' },
    { id: 'b', title: 'Paper moons', date_found, arxiv_id: '0710.90002' },
    { id: 'c', title: 'Paper kites', date_found, publishing_date: '2007-10', relevance_tier: 'definitely' },
    { id: '0', title: 'Paper rings', date_found, publishing_date: '2007-09' },
  );
  expect(searchCatalog(library, 'paper', 'all', 'best', filters).ids).toEqual(['c', 'a', 'b', '0']);
  expect(searchCatalog(library, 'paper', 'all', 'latest', filters).ids).toEqual(['b', 'a', 'c', '0']);
  expect(searchCatalog(library, 'paper', 'all', 'new', filters).ids).toEqual(['b', 'a', 'c', '0']);
});

it('refreshes edited search text and never shares it between catalogs', () => {
  const row = { id: 'paper', title: 'Old title', user_notes: 'Old note' };
  const library = catalog(row);
  expect(searchCatalog(library, 'old', 'all', 'best', filters).ids).toEqual(['paper']);
  row.title = 'New title';
  row.user_notes = 'New note';
  expect(searchCatalog(library, 'old', 'all', 'best', filters).ids).toEqual([]);
  expect(searchCatalog(library, '"new note"', 'all', 'best', filters).ids).toEqual(['paper']);
  expect(searchCatalog(catalog({ id: 'paper', title: 'Another paper' }), 'new', 'all', 'best', filters).ids).toEqual([]);
});

it('highlights punctuation as literal text in the matched fields', () => {
  const title = 'A <G>[x].* model';
  const { terms } = searchCatalog(catalog({ id: 'paper', title }), 'title:"<g>[x].*"', 'all', 'best', filters);
  expect(highlightTokens(title, 'title', terms)).toEqual([
    { text: 'A ', matched: false }, { text: '<G>[x].*', matched: true }, { text: ' model', matched: false },
  ]);
  expect(highlightTokens(title, 'author', terms)).toEqual([{ text: title, matched: false }]);
});
