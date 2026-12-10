import type { Catalog } from './catalog';
import { matchesFilters, type FiltersDraft } from './filters';
import { resolveListName } from './formats/lists';
import { bestOrder, latestOrder } from './ranking';

const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function listMemberIds(
  catalog: Catalog,
  name: string,
  sort: 'best' | 'latest' | 'new',
  filters: FiltersDraft,
  addedAt: Readonly<Record<string, unknown>>,
): string[] {
  const list = resolveListName(catalog.lists, name);
  if (!list) return [];

  const members = catalog.papers.filter(paper => paper.is_hidden !== 'true' && !paper._goneRemote
    && (paper.user_lists ?? '').split('|').some(saved => saved && resolveListName(catalog.lists, saved) === list)
    && matchesFilters(paper, filters, 'list', catalog));
  if (sort === 'best') return bestOrder(members, catalog, filters.interestIds).map(paper => paper.id);
  if (sort === 'latest') return latestOrder(members).map(paper => paper.id);

  return members.map(paper => {
    const stamp = Object.hasOwn(addedAt, paper.id) ? addedAt[paper.id] : undefined;
    return { paper, at: typeof stamp === 'string' ? stamp : '' };
  }).sort((a, b) => compareText(b.at, a.at)
    || compareText(b.paper.date_found ?? '', a.paper.date_found ?? '')
    || compareText(a.paper.id, b.paper.id)).map(({ paper }) => paper.id);
}
