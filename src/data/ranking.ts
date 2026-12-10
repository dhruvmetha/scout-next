import type { Catalog, Paper } from './catalog';

const strengthValues = { about: 1, partly: 0.6, touches: 0.25 };
type Strength = keyof typeof strengthValues;

function isStrength(value: string | undefined): value is Strength {
  return value === 'about' || value === 'partly' || value === 'touches';
}

export function canonicalInterest(value: string, interests: Catalog['interests']) {
  const name = value.trim();
  if (!name || interests.some(row => row.interest_name?.trim() === name)) return name;
  let folded: string | undefined;
  for (const row of interests) {
    const current = row.interest_name?.trim();
    if (!current) continue;
    for (const alias of (row.aliases ?? '').split('|').map(value => value.trim()).filter(Boolean)) {
      if (alias === name) return current;
      if (!folded && alias.toLowerCase() === name.toLowerCase()) folded = current;
    }
  }
  return folded ?? name;
}

export function strengthView(paper: Paper, catalog: Catalog) {
  const canon = (name: string) => canonicalInterest(name, catalog.interests);
  const canonicalStrengths = (text: string) => {
    const entries = new Map<string, string>();
    for (const entry of text.split('|')) {
      const equals = entry.lastIndexOf('=');
      if (equals < 1) continue;
      const name = entry.slice(0, equals).trim();
      const strength = entry.slice(equals + 1).trim();
      if (name && strength) entries.set(name, strength);
    }
    const strengths = new Map<string, string>();
    const aliases = new Map<string, string>();
    for (const [name, strength] of entries) {
      const current = canon(name);
      if (current === name) strengths.set(name, strength);
      else if (!aliases.has(current)) aliases.set(current, strength);
    }
    for (const [name, strength] of aliases) {
      if (!strengths.has(name)) strengths.set(name, strength);
    }
    return strengths;
  };
  const owner = canonicalStrengths(paper.match_strengths ?? '');
  const machine = canonicalStrengths(paper.machine_strengths ?? '');
  const names = (paper.matched_interests ?? '').split('|').map(name => name.trim()).filter(Boolean).map(canon);
  for (const [name, strength] of machine) {
    if (strength !== 'none') names.push(name);
  }

  const matches = [...new Set(names)].filter(name => owner.get(name) !== 'none');
  const strengths = new Map<string, Strength>();
  for (const name of matches) {
    const manual = owner.get(name);
    const automatic = machine.get(name);
    if (isStrength(manual)) strengths.set(name, manual);
    else if (isStrength(automatic)) strengths.set(name, automatic);
  }
  return { matches, strengths };
}

type Level = 'definitely' | 'probably' | 'mildly';
type Match = { name: string; level: Level; strength: Strength; value: number; rated: boolean };

export function scoreParts(paper: Paper, catalog: Catalog) {
  const view = strengthView(paper, catalog);
  const matches: Match[] = [];
  let core: Match | null = null;
  let context: Match | null = null;
  for (const name of view.matches) {
    const interest = catalog.interests.find(row => row.interest_name === name && row.status === 'confirmed');
    if (!interest) continue;
    const mapping = interest.relevance_mapping;
    const level = mapping === 'definitely' || mapping === 'probably' ? mapping : 'mildly';
    const rating = view.strengths.get(name);
    const strength = rating ?? 'partly';
    const value = (level === 'definitely' ? 3 : level === 'probably' ? 1 : 1 / 3) * strengthValues[strength];
    const match: Match = { name, level, strength, value, rated: rating !== undefined };
    matches.push(match);
    if (level === 'definitely') {
      if (!core || value > core.value) core = match;
    } else if (!context || value > context.value) context = match;
  }
  const residual = Math.max(-1, Math.min(1, Number.parseFloat(paper.residual_score ?? '') || 0));
  const score = (core?.value ?? 0) + (context?.value ?? 0) + 0.5 * residual;
  return { matches, core, context, residual, score: Math.round(score * 100) / 100 };
}

function paperScore(paper: Paper, catalog: Catalog) {
  const parts = scoreParts(paper, catalog);
  if (parts.matches.length) return parts.score;
  return paper.relevance_tier === 'definitely' ? 3 : paper.relevance_tier === 'probably' ? 1 : 0.25;
}

export function dynamicRelevance(paper: Paper, catalog: Catalog): Level {
  const score = paperScore(paper, catalog);
  return score >= 2.5 ? 'definitely' : score >= 0.6 ? 'probably' : 'mildly';
}

export function interestStrengthRank(paper: Paper, catalog: Catalog, selectedInterestIds: readonly string[]) {
  if (!selectedInterestIds.length) return 0;
  const { matches, strengths } = strengthView(paper, catalog);
  let strongest = 0;
  for (const id of selectedInterestIds) {
    const name = canonicalInterest(id, catalog.interests);
    if (matches.includes(name)) strongest = Math.max(strongest, strengthValues[strengths.get(name) ?? 'partly']);
  }
  return strongest;
}

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const publicationFormats = [
  /^(?<year>\d{4})-(?<month>\d{1,2})(?:-(?<day>\d{1,2}))?(?:[t ].*)?$/,
  /^(?<monthName>[a-z]{3})[a-z]*\.? (?<day>\d{1,2}),? (?<year>\d{4})$/,
  /^(?<day>\d{1,2}) (?<monthName>[a-z]{3})[a-z]*\.?,? (?<year>\d{4})$/,
  /^(?<monthName>[a-z]{3})[a-z]*\.?,? (?<year>\d{4})$/,
  /(?:^|\D)(?<year>19\d{2}|20\d{2}|2100)(?!\d)/,
];
const dayNumber = (year: number, month: number, day: number) => Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
const monthDays = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

function arxivParts(id: string) {
  const value = id.trim().toLowerCase().replace(/^arxiv:/, '');
  const modern = value.match(/^(\d{2})(\d{2})\.(\d{4,5})(?:v\d+)?$/);
  const legacy = modern ? null : value.match(/^[a-z][a-z.-]*\/(\d{2})(\d{2})(\d{3})(?:v\d+)?$/);
  const parts = modern ?? legacy;
  if (!parts) return null;
  const year = Number(parts[1]), m = Number(parts[2]);
  if (m < 1 || m > 12 || (modern && year < 7)) return null;
  return { y: (legacy && year >= 91 ? 1900 : 2000) + year, m, n: Number(parts[3]) };
}

function paperArxiv(paper: Paper) {
  const urlId = paper.url?.match(/arxiv\.org\/(?:abs|pdf|html)\/([a-z.-]+\/\d{7}|\d{4}\.\d{4,5})/i)?.[1];
  return arxivParts(paper.arxiv_id ?? '') ?? arxivParts(urlId ?? '');
}

function daySpan(year: number, month: number, day: number) {
  if (!month) return { first: dayNumber(year, 1, 1), last: dayNumber(year, 12, 31), at: dayNumber(year, 7, 1) };
  if (!day) return {
    first: dayNumber(year, month, 1), last: dayNumber(year, month, monthDays(year, month)), at: dayNumber(year, month, 15),
  };
  const at = dayNumber(year, month, day);
  return { first: at, last: at, at };
}

export function publicationParts(value: string | undefined) {
  const publication = (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  for (const format of publicationFormats) {
    const parts = publication.match(format)?.groups;
    if (!parts) continue;
    const year = Number(parts.year);
    const month = parts.monthName ? months.indexOf(parts.monthName) + 1 : Number(parts.month ?? 0);
    if (parts.monthName && !month) continue;
    if (year < 1900 || year > 2100 || month > 12) return null;
    const day = Number(parts.day);
    return { year, month, day: month && day >= 1 && day <= monthDays(year, month) ? day : 0 };
  }
  return null;
}

export function releaseDay(paper: Paper) {
  const discovery = paper.date_found?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const y = Number(discovery?.[1]), m = Number(discovery?.[2]), d = Number(discovery?.[3]);
  const found = m >= 1 && m <= 12 && d >= 1 && d <= monthDays(y, m) ? dayNumber(y, m, d) : null;
  const spans = [];
  const publication = publicationParts(paper.publishing_date);
  if (publication) spans.push(daySpan(publication.year, publication.month, publication.day));
  const arxiv = paperArxiv(paper);
  if (arxiv) spans.push(daySpan(arxiv.y, arxiv.m, 0));
  // A venue date set after discovery does not describe a release yet.
  const [earliest] = spans.filter(span => found === null || span.first <= found)
    .sort((a, b) => a.last - b.last || b.first - a.first);
  return earliest?.at ?? found;
}

function arxivNumber(paper: Paper) {
  const arxiv = paperArxiv(paper);
  return arxiv ? (arxiv.y * 100 + arxiv.m) * 100_000 + arxiv.n : -1;
}

const noRelease = -1e9;
const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function bestOrder(
  papers: readonly Paper[],
  catalog: Catalog,
  selectedInterestIds: readonly string[] = [],
  scale?: (paper: Paper) => number,
) {
  return papers.map(paper => ({
    paper,
    strength: interestStrengthRank(paper, catalog, selectedInterestIds),
    score: paperScore(paper, catalog) * (scale?.(paper) ?? 1),
    release: releaseDay(paper) ?? noRelease,
  })).sort((a, b) => b.strength - a.strength || b.score - a.score || b.release - a.release
    || compareText(a.paper.id, b.paper.id)).map(({ paper }) => paper);
}

export function latestOrder(papers: readonly Paper[]) {
  return papers.map(paper => ({ paper, release: releaseDay(paper) ?? noRelease, arxiv: arxivNumber(paper) }))
    .sort((a, b) => b.release - a.release || b.arxiv - a.arxiv || compareText(a.paper.id, b.paper.id))
    .map(({ paper }) => paper);
}

export function recentlyAddedOrder(papers: readonly Paper[], catalog: Catalog, screen: 'foryou' | 'following' | 'search') {
  return papers.map(paper => ({
    paper,
    found: paper.date_found ?? '',
    release: releaseDay(paper) ?? noRelease,
    arxiv: screen === 'following' ? 0 : arxivNumber(paper),
    score: screen === 'foryou' ? paperScore(paper, catalog) : 0,
  })).sort((a, b) => compareText(b.found, a.found) || b.release - a.release || b.arxiv - a.arxiv
    || b.score - a.score || compareText(a.paper.id, b.paper.id)).map(({ paper }) => paper);
}
