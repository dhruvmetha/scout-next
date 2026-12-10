import type { Catalog, Paper } from './catalog';
import { strengthView } from './ranking';

const indices = new WeakMap<Catalog, {
  docs: Map<Paper, { tokens: Set<string>; title: string }>;
  weights: Map<string, number>;
}>();
const stopWords = new Set(('a an the for of with via using in on to and or from by is are be can will has have not but as at new novel '
  + 'toward towards learning learned robot robots robotic robotics based model models policy policies control system systems '
  + 'approach method methods framework data driven through under its their we our this that these than into over').split(' '));
const normalizedTitle = (paper: Paper) => paper.title.toLowerCase().replace(/[^a-z0-9]/g, '');

function describe(paper: Paper, catalog: Catalog) {
  const authors = paper.authors === 'not specified' ? '' : paper.authors ?? '';
  const surnames = authors.split(/,|\band\b/).map(author =>
    author.trim().split(/\s+/).at(-1)?.toLowerCase().replace(/[^a-z]/g, '') ?? '');
  const words = `${paper.title} ${paper.headline ?? ''}`.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/);
  return new Set([
    ...surnames.filter(name => name.length > 2).map(name => `a:${name}`),
    ...words.filter(word => word.length > 2 && !stopWords.has(word)).map(word => `w:${word}`),
    ...strengthView(paper, catalog).matches.map(name => `i:${name}`),
  ]);
}

export function relatedTo(paper: Paper, catalog: Catalog, limit: number): string[] {
  let index = indices.get(catalog);
  if (!index) {
    const frequency = new Map<string, number>();
    const docs = new Map(catalog.papers.filter(row => row.is_hidden !== 'true' && !row._goneRemote).map(row => {
      const tokens = describe(row, catalog);
      for (const token of tokens) frequency.set(token, (frequency.get(token) ?? 0) + 1);
      return [row, { tokens, title: normalizedTitle(row) }] as const;
    }));
    const weights = new Map([...frequency].map(([token, count]) => [token, token.startsWith('a:') ? 3
      : Math.log(docs.size / count) * (token.startsWith('i:') ? 0.5 : 1)]));
    index = { docs, weights };
    indices.set(catalog, index);
  }

  const { docs, weights } = index;
  const source = docs.get(paper)?.tokens ?? describe(paper, catalog);
  const title = normalizedTitle(paper);
  const scored = [];
  for (const [row, doc] of docs) {
    if (row.id === paper.id || doc.title === title) continue;
    let score = 0;
    for (const token of doc.tokens) if (source.has(token)) score += weights.get(token) ?? 0;
    if (score > 0) scored.push({ id: row.id, score: score - Number(row.is_read === 'true') });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map(({ id }) => id);
}
