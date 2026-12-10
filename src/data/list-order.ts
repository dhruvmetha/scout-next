import type { Catalog, Paper } from './catalog';
import { matchesFilters, type FiltersDraft } from './filters';
import { machineLanes, resolveListName } from './formats/lists';
import { bestOrder, latestOrder, scoreParts } from './ranking';
import { relatedTo } from './related';

type Sort = 'best' | 'latest' | 'new';
type Rank = { id: string; found: boolean; count: number; best: number };

const suggestionNeighbours = 20;
const destinationNeighbours = 10;
const readingListId = 'to-read';
const reservedLists = ['To read', ...machineLanes];
const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const compareRank = (a: Rank, b: Rank) => Number(b.found) - Number(a.found) || b.count - a.count || a.best - b.best;

function memberships(catalog: Catalog, paper: Paper) {
  return (paper.user_lists ?? '').split('|').flatMap(saved => {
    const name = saved && resolveListName(catalog.lists, saved);
    return name ? [name] : [];
  });
}

function listMembers(catalog: Catalog, name: string) {
  const list = resolveListName(catalog.lists, name);
  return list ? catalog.papers.filter(paper => paper.is_hidden !== 'true' && !paper._goneRemote
    && memberships(catalog, paper).includes(list)) : [];
}

export function listMemberIds(
  catalog: Catalog,
  name: string,
  sort: Sort,
  filters: FiltersDraft,
  addedAt: Readonly<Record<string, unknown>>,
): string[] {
  const members = listMembers(catalog, name).filter(paper => matchesFilters(paper, filters, 'list', catalog));
  if (sort === 'best') return bestOrder(members, catalog, filters.interestIds).map(paper => paper.id);
  if (sort === 'latest') return latestOrder(members).map(paper => paper.id);

  return members.map(paper => {
    const stamp = Object.hasOwn(addedAt, paper.id) ? addedAt[paper.id] : undefined;
    return { paper, at: typeof stamp === 'string' ? stamp : '' };
  }).sort((a, b) => compareText(b.at, a.at)
    || compareText(b.paper.date_found ?? '', a.paper.date_found ?? '')
    || compareText(a.paper.id, b.paper.id)).map(({ paper }) => paper.id);
}

function rankedCandidates(
  candidates: readonly Paper[], seeds: ReadonlySet<Paper>, related: ReadonlyMap<Paper, string[]>,
) {
  const seedIds = new Set([...seeds].map(seed => seed.id));
  const ranks = new Map<string, Rank>();
  for (const seed of seeds) related.get(seed)?.forEach((id, best) => {
    const prior = ranks.get(id);
    ranks.set(id, { id, found: false, count: (prior?.count ?? 0) + 1, best: Math.min(best, prior?.best ?? best) });
  });
  return candidates.flatMap<Rank>(paper => {
    const [source, , kind, ...ref] = (paper.source_ref ?? '').split(':');
    if (source === 'quickread' && (kind === 'near' || kind === 'star') && seedIds.has(ref.join(':'))) {
      return [{ id: paper.id, found: true, count: 0, best: 0 }];
    }
    const relatedRank = ranks.get(paper.id);
    return relatedRank ? [relatedRank] : [];
  });
}

export function personalListOrder(
  catalog: Catalog, name: string, sort: Sort, filters: FiltersDraft,
  addedAt: Readonly<Record<string, unknown>>, notFor: readonly string[] = [],
) {
  const memberIds = listMemberIds(catalog, name, sort, filters, addedAt);
  const seeds = new Set(listMembers(catalog, name));
  if (!seeds.size) return { memberIds, suggestionIds: [] };

  const excluded = new Set(notFor);
  const pool = catalog.papers.filter(paper => !seeds.has(paper) && !excluded.has(paper.id)
    && paper.is_hidden?.toLowerCase() !== 'true' && !paper._goneRemote && paper.is_read !== 'true' && paper.is_passed !== 'true'
    && scoreParts(paper, catalog).matches.length && matchesFilters(paper, filters, 'list', catalog));
  const related = new Map([...seeds].map(seed => [seed, relatedTo(seed, catalog, suggestionNeighbours)]));
  const suggestionIds = rankedCandidates(bestOrder(pool, catalog), seeds, related).sort(compareRank).map(({ id }) => id);
  return { memberIds, suggestionIds };
}

export function nearestListId(catalog: Catalog, paperId: string) {
  const candidate = catalog.papers.find(paper => paper.id === paperId);
  if (!candidate) return readingListId;

  const lists = new Map<string, { seeds: Set<Paper>; firstSeen: string }>();
  for (const paper of catalog.papers) {
    if (paper._goneRemote) continue;
    for (const name of memberships(catalog, paper)) {
      if (reservedLists.includes(name)) continue;
      const list = lists.get(name) ?? { seeds: new Set<Paper>(), firstSeen: '' };
      if (paper.date_found && (!list.firstSeen || paper.date_found < list.firstSeen)) list.firstSeen = paper.date_found;
      if (paper.is_hidden !== 'true') list.seeds.add(paper);
      lists.set(name, list);
    }
  }

  const seeds = new Set([...lists.values()].flatMap(list => [...list.seeds]));
  if (!seeds.size) return readingListId;
  const related = new Map([...seeds].map(seed => [seed, relatedTo(seed, catalog, destinationNeighbours)]));
  const definitions = Object.entries(catalog.lists);
  const ranked = [...lists].flatMap(([name, { seeds, firstSeen }]) => {
    const [rank] = rankedCandidates([candidate], seeds, related);
    if (!rank) return [];
    const definition = definitions.find(([, list]) => !list.deleted && list.name === name);
    return [{ rank, name, id: definition?.[0] ?? `legacy:${name}`, created: definition?.[1].created ?? firstSeen }];
  });
  return ranked.sort((a, b) => compareRank(a.rank, b.rank) || a.created.localeCompare(b.created)
    || a.name.localeCompare(b.name))[0]?.id ?? readingListId;
}
