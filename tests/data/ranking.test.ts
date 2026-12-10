import { expect, it } from 'vitest';
import type { Catalog } from '../../src/data/catalog';
import { recentlyAddedOrder } from '../../src/data/ranking';

it('breaks Search discovery and release ties by arXiv number and ID', () => {
  const base = { title: 'Paper folds', date_found: '2025-11-01' };
  const catalog: Catalog = { head: 'fixture', people: [], interests: [], lists: {}, papers: [
    { ...base, id: 'a-low', arxiv_id: '2510.00001' },
    { ...base, id: 'b-high', arxiv_id: '2510.00002' },
    { ...base, id: 'c-high', arxiv_id: '2510.00002', relevance_tier: 'definitely' },
  ] };
  expect(recentlyAddedOrder(catalog.papers, catalog, 'search').map(({ id }) => id))
    .toEqual(['b-high', 'c-high', 'a-low']);
});
