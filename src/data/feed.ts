import type { Catalog, Paper } from './catalog';
import { machineLanes, resolveListName } from './formats/lists';
import { bestOrder, latestOrder, recentlyAddedOrder, scoreParts } from './ranking';

type Screen = 'foryou' | 'following';
type Sort = 'best' | 'latest' | 'new';

const authorSeparator = /\s*(?:,|;|(?<![\p{L}\p{N}_])and(?![\p{L}\p{N}_])|&)\s*/u;
const suffixes = ['jr', 'sr', 'ii', 'iii', 'iv'];

function peopleFold(name: string) {
  const parts = name.normalize('NFKD').replace(/['`‘’ʼ]|\P{ASCII}/gu, '').toLowerCase()
    .split(/[^a-z0-9]+/).filter(part => part && !suffixes.includes(part));
  return parts.length >= 3 ? [parts[0], parts.at(-1)].join(' ') : parts.join(' ');
}

function followedNames(catalog: Catalog) {
  const names = new Map<string, string>();
  for (const person of catalog.people) {
    if (person.status?.trim() !== 'confirmed') continue;
    const since = person.date_updated?.trim() || person.date_added?.trim() || '';
    for (const name of [person.display_name ?? '', ...(person.aliases ?? '').split('|')]) {
      const folded = peopleFold(name);
      if (folded.includes(' ') && !names.has(folded)) names.set(folded, since);
    }
  }
  return names;
}

function matchedAuthors(paper: Paper, names: ReadonlyMap<string, string>, anyDate: boolean) {
  const day = paper.date_found?.trim().slice(0, 10) ?? '';
  if (!names.size || (!anyDate && !day)) return null;
  const marks = new Set<string>();
  for (const author of (paper.authors ?? '').split(authorSeparator)) {
    const name = peopleFold(author);
    const since = names.get(name);
    if (since !== undefined && (anyDate || day >= since)) marks.add(name);
  }
  return marks.size ? marks : null;
}

export function followMarks(paper: Paper, catalog: Catalog, inFollowing = false) {
  return matchedAuthors(paper, followedNames(catalog), inFollowing);
}

export function feedPool(catalog: Catalog, screen: Screen) {
  const visible = catalog.papers.filter(paper =>
    paper.is_hidden?.toLowerCase() !== 'true' && !paper._goneRemote && paper.is_passed !== 'true');
  if (screen === 'following') {
    const names = followedNames(catalog);
    return visible.filter(paper => matchedAuthors(paper, names, true));
  }
  return visible.filter(paper => paper.is_read !== 'true' && paper.is_starred !== 'true'
    && !(paper.user_lists ?? '').split('|').some(name =>
      name && !machineLanes.includes(name) && resolveListName(catalog.lists, name) !== null)
    && scoreParts(paper, catalog).matches.length);
}

function currentTaste(taste: Catalog['taste']) {
  if (!taste) return undefined;
  const age = Date.now() - Date.parse(taste.generated_at);
  return age >= -300_000 && age <= 48 * 3_600_000 ? taste : undefined;
}

export function tastePromote(
  catalog: Catalog, preparedFor: Catalog, signal: AbortSignal, canRefresh: boolean, activeTaste: Catalog['taste'],
) {
  // The caller uses the same press guard for catalog refresh and taste promotion.
  return canRefresh && !signal.aborted && catalog === preparedFor ? currentTaste(preparedFor.taste) : activeTaste;
}

export function orderedFeedIds(
  filteredPool: readonly Paper[], catalog: Catalog, screen: Screen, sort: Sort,
  selectedInterestIds: readonly string[], activeTaste: Catalog['taste'],
): string[] {
  if (sort === 'latest') return latestOrder(filteredPool).map(paper => paper.id);
  if (sort === 'new') return recentlyAddedOrder(filteredPool, catalog, screen === 'foryou').map(paper => paper.id);

  const taste = screen === 'foryou' && activeTaste === catalog.taste ? currentTaste(activeTaste) : undefined;
  const scale = taste && ((paper: Paper) => {
    const score = taste.scores.get(paper.id) ?? 0;
    return 1 + 0.10 * Math.max(-1, Math.min(1, score / 0.10));
  });
  return bestOrder(filteredPool, catalog, selectedInterestIds, scale).map(paper => paper.id);
}
