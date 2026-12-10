import type { Catalog, Paper } from './catalog';
import { confirmedPicks, matchesFilters, type FiltersDraft, type sortLoad } from './filters';
import { dynamicRelevance, interestStrengthRank, latestOrder, recentlyAddedOrder, releaseDay, scoreParts, strengthView } from './ranking';
import { rowVenueLabel } from './venues';

const fieldWeights = { title: 4, author: 3, venue: 2, interest: 2, year: 1, summary: 1, abstract: 1 };
type Field = keyof typeof fieldWeights;
type Term = { field: Field | null; text: string; raw: string; id: string };
const fieldNames = new Map<string, Field>([
  ['title', 'title'], ['headline', 'title'], ['author', 'author'], ['authors', 'author'], ['by', 'author'],
  ['venue', 'venue'], ['in', 'venue'], ['interest', 'interest'], ['interests', 'interest'],
  ['year', 'year'], ['summary', 'summary'], ['abstract', 'abstract'],
]);

const normalize = (text: string) => text.trim().replace(/\s+/g, ' ');
const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const unquote = (text: string) => text.replace(/\\(["\\])/g, '$1');

export function parseSearchTerms(query: string): Term[] {
  const terms = new Map<string, Term>();
  const add = (field: Field | null, value: string, raw: string) => {
    const text = normalize(value);
    const id = `${field ?? ''}:${text.toLowerCase()}`;
    if (text && !terms.has(id)) terms.set(id, { field, text, raw: raw.trim(), id });
  };
  const words = (segment: string) => {
    for (const [raw, phrase] of segment.matchAll(/"((?:\\.|[^"\\])*)"?|\S+/g)) {
      add(null, phrase === undefined ? raw : unquote(phrase), raw);
    }
  };
  const quoted: boolean[] = [];
  let inQuote = false;
  for (let i = 0; i < query.length; i++) {
    quoted[i] = inQuote;
    if (query[i] === '\\' && /["\\]/.test(query[i + 1] ?? '')) quoted[++i] = inQuote;
    else if (query[i] === '"') inQuote = !inQuote;
  }
  const marks = [...query.matchAll(/(^|\s)([A-Za-z]+):/g)].flatMap(match => {
    const [raw, space, name] = match;
    const field = fieldNames.get(name?.toLowerCase() ?? '');
    const start = match.index + (space?.length ?? 0);
    return field && !quoted[start] ? [{ field, start, end: match.index + raw.length }] : [];
  });
  words(query.slice(0, marks[0]?.start));
  for (const [i, { field, start, end }] of marks.entries()) {
    const segment = query.slice(end, marks[i + 1]?.start);
    const value = segment.match(/^\s*(?:"((?:\\.|[^"\\])*)"?|(\S+))/);
    if (!value) continue;
    add(field, value[1] === undefined ? value[2] ?? '' : unquote(value[1]), query.slice(start, end + value[0].length));
    words(segment.slice(value[0].length));
  }
  return [...terms.values()];
}

const textByCatalog = new WeakMap<Catalog, WeakMap<Paper, SearchText>>();
type SearchText = {
  source: readonly string[];
  title: string;
  heading: string;
  qualifiedTitle: string;
  author: string;
  venue: string;
  summary: string;
  abstract: string;
  body: string;
  qualifiedVenue?: string;
};

const quality = { definitely: 0, probably: 1, mildly: 2 };

export function searchCatalog(
  catalog: Catalog, query: string, matchMode: 'all' | 'any', sort: ReturnType<typeof sortLoad>, filters: FiltersDraft,
) {
  const terms = parseSearchTerms(query);
  const needles = terms.map(({ field, text }) => ({ field, word: text.toLowerCase() }));
  const exactTitle = sort === 'best' ? normalize(query).toLowerCase() : '';
  const interestIds = confirmedPicks(filters.interestIds, catalog);
  const hasFilters = interestIds.length || filters.venueIds.length || filters.year.mode !== 'any'
    || (filters.show && filters.show !== 'all') || filters.listIds?.length;
  const cache = textByCatalog.get(catalog) ?? new WeakMap<Paper, SearchText>();
  textByCatalog.set(catalog, cache);
  const wordMatches: Paper[] = [];
  const records: { paper: Paper; score: number; exact: number }[] = [];
  for (const paper of catalog.papers) {
    let score = 0;
    let exact = 0;
    if (needles.length) {
      const source = [paper.title, paper.headline ?? '', paper.authors ?? '', paper.venue ?? '', paper.summary ?? '',
        paper.abstract ?? '', paper.user_notes ?? '', paper.publishing_date ?? ''];
      let text = cache.get(paper);
      if (!text || text.source.some((value, i) => value !== source[i])) {
        const [title = '', headline = '', author = '', venue = '', summary = '', abstract = '', notes = ''] =
          source.map(value => value.toLowerCase());
        text = { source, title, heading: `${headline} ${title}`, qualifiedTitle: `${headline}\n${title}`,
          author, venue, summary, abstract, body: `${summary} ${abstract}\n${notes}` };
        cache.set(paper, text);
      }
      let interests: string | undefined;
      for (const { field, word } of needles) {
        let hit = 0;
        if (field === null) {
          if (text.title.includes(word)) hit = 5;
          else if (text.heading.includes(word)) hit = 4;
          else if (text.author.includes(word)) hit = 3;
          else if (text.venue.includes(word)) hit = 2;
          else if (text.body.includes(word)) hit = 1;
        } else {
          let value: string;
          if (field === 'interest') {
            value = interests ??= strengthView(paper, catalog).matches.join('\n').toLowerCase();
          } else if (field === 'title') {
            value = text.qualifiedTitle;
          } else if (field === 'venue') {
            value = text.qualifiedVenue ??= `${text.venue}\n${rowVenueLabel(paper).toLowerCase()}`;
          } else if (field === 'year') {
            const date = normalize(paper.publishing_date ?? '').toLowerCase();
            const iso = date.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?(?:[t ].*)?$/);
            const year = Number(iso ? iso[1] : date.match(/(?:^|\D)(19\d{2}|20\d{2}|2100)(?!\d)/)?.[1]);
            value = year >= 1900 && year <= 2100 && Number(iso?.[2] ?? 0) <= 12 ? String(year) : '';
          } else {
            value = text[field];
          }
          if (value.includes(word)) hit = fieldWeights[field];
        }
        if (!hit && matchMode === 'all') {
          score = 0;
          break;
        }
        score += hit;
      }
      if (!score) continue;
      exact = Number(!!exactTitle && exactTitle === normalize(text.title));
    }
    wordMatches.push(paper);
    if (!hasFilters || matchesFilters(paper, filters, 'search', catalog)) records.push({ paper, score, exact });
  }

  let ordered: Paper[];
  if (sort === 'best') {
    ordered = records.map(({ paper, score, exact }) => ({
      paper, exact, score: needles.length ? score : scoreParts(paper, catalog).score,
      strength: interestStrengthRank(paper, catalog, interestIds),
      quality: quality[dynamicRelevance(paper, catalog)], release: releaseDay(paper) ?? -1e9,
    })).sort((a, b) => b.exact - a.exact || b.strength - a.strength || b.score - a.score || a.quality - b.quality
      || b.release - a.release || compareText(a.paper.id, b.paper.id)).map(({ paper }) => paper);
  } else {
    const papers = records.map(({ paper }) => paper);
    ordered = sort === 'new' ? recentlyAddedOrder(papers, catalog, 'search') : latestOrder(papers);
  }
  return { terms, total: wordMatches.length, ids: ordered.map(({ id }) => id), wordMatches };
}

export function highlightTokens(text: string, field: Field | 'headline', terms: readonly Term[]) {
  const scope = field === 'headline' ? 'title' : field;
  const words = terms.filter(term => !term.field || term.field === scope)
    .map(term => term.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const parts: { text: string; matched: boolean }[] = [];
  let end = 0;
  if (words.length > 1) words.unshift(words.join('\\s+'));
  if (words.length) {
    for (const { 0: match, index } of text.matchAll(new RegExp(words.join('|'), 'gi'))) {
      if (index > end) parts.push({ text: text.slice(end, index), matched: false });
      parts.push({ text: match, matched: true });
      end = index + match.length;
    }
  }
  if (end < text.length) parts.push({ text: text.slice(end), matched: false });
  return parts;
}
