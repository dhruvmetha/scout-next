import { afterEach, expect, it, vi } from 'vitest';
import type { Catalog, Paper } from '../../src/data/catalog';
import * as ranking from '../../src/data/ranking';
import { relatedTo } from '../../src/data/related';

function catalogWith(...papers: Paper[]): Catalog {
  return { head: 'fixture', papers, interests: [], people: [], lists: {} };
}

afterEach(() => vi.restoreAllMocks());

it('indexes each paper once across two queries for one catalog', () => {
  const seed = { id: 'seed', title: 'Latch geometry', authors: 'Mira Finch' };
  const neighbour = { id: 'related', title: 'Spring notes', authors: 'Tess Finch' };
  const catalog = catalogWith(seed, neighbour);
  const describe = vi.spyOn(ranking, 'strengthView');
  expect(relatedTo(seed, catalog, 1)).toEqual(['related']);
  expect(relatedTo(neighbour, catalog, 1)).toEqual(['seed']);
  expect(describe).toHaveBeenCalledTimes(2);
});

it('leaves hidden and gone papers out of the results and word frequencies', () => {
  const seed = { id: 'seed', title: 'Hinge geometry', authors: 'Mira Finch' };
  const catalog = catalogWith(seed,
    { id: 'visible', title: 'Hinge measurements' },
    { id: 'hidden', title: 'Latch notes', authors: 'Tess Finch', is_hidden: 'true' },
    { id: 'gone', title: 'Spring notes', authors: 'Ari Finch', _goneRemote: 'true' },
  );
  expect(relatedTo(seed, catalog, 10)).toEqual([]);
});

it('ranks a read paper below an equally related unread paper', () => {
  const seed = { id: 'seed', title: 'Latch geometry', authors: 'Mira Finch' };
  const catalog = catalogWith(seed,
    { id: 'read', title: 'Spring notes', authors: 'Tess Finch', is_read: 'true' },
    { id: 'unread', title: 'Clasp notes', authors: 'Ari Finch' },
  );
  expect(relatedTo(seed, catalog, 2)).toEqual(['unread', 'read']);
});

it('skips papers with the same normalized title', () => {
  const seed = { id: 'seed', title: 'Field-Hinges', authors: 'Mira Finch' };
  const catalog = catalogWith(seed, { id: 'duplicate', title: 'field hinges', authors: 'Mira Finch' });
  expect(relatedTo(seed, catalog, 2)).toEqual([]);
});

it('keeps Classic catalog order for equally related papers', () => {
  const seed = { id: 'seed', title: 'Latch geometry', authors: 'Mira Finch' };
  const catalog = catalogWith(seed,
    { id: 'z-paper', title: 'Spring notes', authors: 'Tess Finch' },
    { id: 'a-paper', title: 'Clasp notes', authors: 'Ari Finch' },
  );
  expect(relatedTo(seed, catalog, 2)).toEqual(['z-paper', 'a-paper']);
});

it('describes a source paper outside the index', () => {
  const source = { id: 'outside', title: 'Latch geometry', authors: 'Mira Finch' };
  const catalog = catalogWith({ id: 'related', title: 'Clasp notes', authors: 'Ari Finch' });
  expect(relatedTo(source, catalog, 1)).toEqual(['related']);
});
