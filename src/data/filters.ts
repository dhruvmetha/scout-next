import { readStorage, writeStorage } from '../platform/storage';
import type { Catalog, Paper } from './catalog';
import { machineLanes, resolveListName } from './formats/lists';
import venues from './formats/venues.json';
import { isRecord } from './json';
import { releaseDay, strengthView } from './ranking';

const sortKeys = {
  foryou: 'scholar_feed_sort_v1', following: 'scholar_following_sort_v1',
  list: 'scholar_listpage_sort_v1', search: 'scholar_search_sort_v1',
} as const;

export type FilterScreen = keyof typeof sortKeys;
type Sort = 'best' | 'latest' | 'new';
type FilterYear = { mode: 'any' } | { mode: 'since'; since: number } | { mode: 'range'; from: number; to: number };
export type FiltersDraft = {
  interestIds: readonly string[];
  venueIds: readonly string[];
  year: FilterYear;
  show?: 'all' | 'read' | 'unread';
  listIds?: readonly string[];
};

type FilterPreferences = Record<FilterScreen, FiltersDraft>;
type Choice = { id: string; label: string; checked: boolean };
type SearchChoices = { show?: NonNullable<FiltersDraft['show']>; lists?: Choice[] };
const filterKey = 'scholar_filters_v2';
const listMetaKey = 'scholar_list_meta_v1';
const noVenue = 'No venue yet';
const toRead = 'To read';
const readingListId = 'to-read';
const currentYear = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric' });

const venueRules = venues.map(([name, , kind, pattern, flags]) => {
  if (name === undefined || pattern === undefined) throw new Error('Incomplete venue rule');
  return { name, kind, match: new RegExp(pattern, flags) };
});
const interestCountCache = new WeakMap<Catalog, Map<string, number>>();

function paperVenueName(raw: string) {
  const findings = raw.match(/^(Findings of .+?)(?:\s+20\d{2})?$/i)?.[1];
  if (findings) return findings.trim();
  if (!raw || raw === 'not specified') return '';
  if (/ph\.?\s?d|thesis|dissertation/i.test(raw)) return 'Theses';
  const known = venueRules.find(venue => venue.match.test(raw));
  if (/workshop/i.test(raw) && !/Algorithmic Foundations/i.test(raw)) {
    const conference = venueRules.find(venue => venue.kind === 'conference' && venue.match.test(raw))?.name;
    return conference ? `${conference} Workshops` : 'Other workshops';
  }
  if (/submitted|submission/i.test(raw)) return '';
  if (known) return known.name;
  if (/arxiv|engrxiv|hal|openreview|^preprint$/i.test(raw)) return '';
  if (/^IEEE Transactions \(/i.test(raw)) return 'IEEE Transactions';
  const cleaned = raw.replace(/\s*\(.*?\)\s*/g, ' ').replace(/\b20\d{2}\b/g, '').replace(/\s+/g, ' ').trim();
  const name = cleaned || raw;
  return name === 'Unknown venue' ? '' : name;
}

function confirmedPicks(ids: readonly string[], catalog: Catalog) {
  return [...new Set(ids.flatMap(id => {
    const name = id.trim();
    if (!name) return [];
    const alias = name.toLowerCase();
    const current = catalog.interests.find(row => row.interest_name?.trim() === name)
      ?? catalog.interests.find(row => row.aliases?.split('|').some(value => value.trim() === name))
      ?? catalog.interests.find(row => row.aliases?.split('|').some(value => value.trim().toLowerCase() === alias));
    return current?.status === 'confirmed' && current.interest_name?.trim() ? [current.interest_name.trim()] : [];
  }))];
}

function listName(id: string, catalog: Catalog) {
  return resolveListName(catalog.lists, id, id) ?? id;
}

function filterStateForMatch(draft: FiltersDraft, screen: FilterScreen, catalog: Catalog): FiltersDraft {
  return {
    ...draft, interestIds: confirmedPicks(draft.interestIds, catalog), year: filterYear(draft.year),
    ...(screen === 'search' && draft.listIds && { listIds: draft.listIds.map(id => listName(id, catalog)) }),
  };
}

function matchSections(paper: Paper, draft: FiltersDraft, screen: FilterScreen, catalog: Catalog) {
  const rawVenue = paper.venue?.trim() ?? '';
  const venueName = paperVenueName(rawVenue);
  const venueId = venueName || noVenue;
  const edition = venueName && rawVenue.match(/\b(20\d{2})\b/)?.[1];
  const day = edition ? null : releaseDay(paper);
  const year = edition ? Number(edition) : day === null ? null : new Date(day * 86_400_000).getUTCFullYear();
  const { matches, strengths } = strengthView(paper, catalog);
  const interestIds = screen === 'search' ? matches : matches.filter(id => strengths.get(id) !== 'touches');
  const interest = !draft.interestIds.length || draft.interestIds.some(id => interestIds.includes(id));
  const venue = !draft.venueIds.length || draft.venueIds.includes(venueId);
  const selected = draft.year;
  const inYear = selected.mode === 'any' || (year !== null && (selected.mode === 'since' ? year >= selected.since
    : year >= selected.from && year <= selected.to));
  const other = inYear && (screen !== 'search' || (
    (!draft.show || draft.show === 'all' || draft.show === (paper.is_read === 'true' ? 'read' : 'unread'))
    && (!draft.listIds?.length || (paper.user_lists ?? '').split('|').some(name => {
      const trimmed = name.trim();
      const current = resolveListName(catalog.lists, trimmed);
      return draft.listIds?.includes(trimmed) || (current !== null && draft.listIds?.includes(current));
    }))));
  return { interest, venue, other, interestIds, matches, venueId, year };
}

export function matchesFilters(paper: Paper, draft: FiltersDraft, screen: FilterScreen, catalog: Catalog) {
  const { interest, venue, other } = matchSections(paper, filterStateForMatch(draft, screen, catalog), screen, catalog);
  return interest && venue && other;
}

// The caller supplies word matches, list members or the unfiltered feed.
export function filterChoices(pool: readonly Paper[], draft: FiltersDraft, screen: FilterScreen, catalog: Catalog) {
  const retained = filterStateForMatch(draft, screen, catalog);
  const interestCounts = new Map<string, number>();
  const venueCounts = new Map<string, number>();
  const frequency = new Map(draft.venueIds.map(id => [id, 0]));
  const years = new Set<number>();
  const cachedCounts = interestCountCache.get(catalog);
  const effective = cachedCounts ? undefined : new Map<Paper, readonly string[]>();
  let matchingCount = 0;
  for (const paper of pool) {
    const { interest, venue, other, interestIds, matches, venueId, year } = matchSections(paper, retained, screen, catalog);
    effective?.set(paper, matches);
    frequency.set(venueId, (frequency.get(venueId) ?? 0) + 1);
    if (year !== null) years.add(year);
    if (!other) continue;
    if (interest && venue) matchingCount++;
    if (interest) venueCounts.set(venueId, (venueCounts.get(venueId) ?? 0) + 1);
    if (venue) for (const id of interestIds) interestCounts.set(id, (interestCounts.get(id) ?? 0) + 1);
  }
  const levels = ['definitely', 'probably', 'mildly'];
  const globalCounts = cachedCounts ?? new Map<string, number>();
  if (!cachedCounts) {
    for (const paper of catalog.papers) {
      for (const id of effective?.get(paper) ?? strengthView(paper, catalog).matches) {
        globalCounts.set(id, (globalCounts.get(id) ?? 0) + 1);
      }
    }
    interestCountCache.set(catalog, globalCounts);
  }
  const interestLevels = new Map<string, number>();
  for (const row of catalog.interests) {
    const id = row.interest_name?.trim();
    if (!id || row.status !== 'confirmed' || interestLevels.has(id)) continue;
    const level = levels.indexOf(row.relevance_mapping ?? '');
    interestLevels.set(id, level < 0 ? levels.length : level);
  }
  const interests = [...interestLevels].sort(([a, al], [b, bl]) => al - bl
    || (globalCounts.get(b) ?? 0) - (globalCounts.get(a) ?? 0) || a.localeCompare(b))
    .map(([id, level]) => ({ id, label: id, group: level === 0 ? 'Core' as const : 'Related' as const,
      count: interestCounts.get(id) ?? 0, checked: retained.interestIds.includes(id) }));
  const venues = [...frequency].sort(([a, an], [b, bn]) => Number(a === noVenue) - Number(b === noVenue)
    || bn - an || a.localeCompare(b)).map(([id]) => ({
    id, label: id, count: venueCounts.get(id) ?? 0, checked: draft.venueIds.includes(id),
  }));
  if (draft.year.mode === 'range') {
    years.add(draft.year.from);
    years.add(draft.year.to);
  }
  const now = Number(currentYear.format(new Date()));
  const base: { interests: typeof interests; venues: typeof venues; years: number[]; sinceYears: number[];
    year: FilterYear; matchingCount: number } & SearchChoices = {
    interests, venues, years: [...years].sort((a, b) => b - a), sinceYears: [now, now - 1, now - 2, now - 4],
    year: draft.year, matchingCount };
  if (screen !== 'search') return base;

  const projects = new Map<string, { id: string; created: string }>();
  for (const paper of catalog.papers) {
    for (const stored of (paper.user_lists ?? '').split('|')) {
      if (!stored || stored === toRead || machineLanes.includes(stored)) continue;
      const name = resolveListName(catalog.lists, stored);
      if (name === null || name === toRead) continue;
      const prior = projects.get(name)?.created;
      const found = paper.date_found ?? '';
      if (prior === undefined || (found && (!prior || found < prior))) projects.set(name, { id: name, created: found });
    }
  }
  for (const [id, list] of Object.entries(catalog.lists)) {
    if (!list.deleted && list.name !== toRead) projects.set(list.name, { id, created: list.created });
  }
  const ids = [readingListId, ...[...projects].sort(([a, av], [b, bv]) => av.created.localeCompare(bv.created)
    || a.localeCompare(b)).map(([, { id }]) => id)];
  for (const id of draft.listIds ?? []) {
    if (!ids.some(current => listName(current, catalog) === listName(id, catalog))) ids.push(id);
  }
  const lists = ids.map(id => {
    const name = listName(id, catalog);
    return { id, label: name === toRead ? 'Reading list' : name, checked: retained.listIds?.includes(name) ?? false };
  });
  return { ...base, show: draft.show ?? 'all', lists };
}

function filterYear(value: unknown): FilterYear {
  const valid = (year: unknown): year is number => typeof year === 'number' && Number.isInteger(year) && year >= 1000 && year <= 9999;
  if (Array.isArray(value) && value.length) {
    let from = 9999, to = 1000;
    for (const item of value) {
      const year: unknown = typeof item === 'string' ? Number(item) : item;
      if (!valid(year)) return { mode: 'any' };
      from = Math.min(from, year);
      to = Math.max(to, year);
    }
    return { mode: 'range', from, to };
  }
  if (isRecord(value)) {
    if (value.mode === 'since' && valid(value.since)) return { mode: 'since', since: value.since };
    if (value.mode === 'range' && valid(value.from) && valid(value.to)) {
      return { mode: 'range', from: Math.min(value.from, value.to), to: Math.max(value.from, value.to) };
    }
  }
  return { mode: 'any' };
}

function saveFilters(preferences: FilterPreferences) {
  try {
    writeStorage('local', filterKey, Object.fromEntries(Object.entries(preferences).map(([screen, value]) =>
      [screen, { venue: value.venueIds, year: value.year }])));
  } catch { /* The applied values are still available in memory. */ }
}

function devicePreference(name: string) {
  try { return readStorage('local', name); }
  catch { return undefined; }
}

export function filterLoad(): FilterPreferences {
  const current = devicePreference(filterKey);
  const parsed = current === null ? devicePreference('scholar_filters_v1') : current;
  const stored = isRecord(parsed) ? parsed : {};
  const preferences = { foryou: load('foryou'), following: load('following'), list: load('list'), search: load('search') };
  if (current === null && isRecord(parsed)) saveFilters(preferences);
  return preferences;

  function load(screen: FilterScreen): FiltersDraft {
    const value = stored[screen];
    const row = isRecord(value) ? value : {};
    const venueIds = Array.isArray(row.venue) ? [...new Set(row.venue.filter(id => typeof id === 'string'))].slice(0, 200) : [];
    return { interestIds: [], venueIds, year: filterYear(row.year), ...(screen === 'search' && { show: 'all', listIds: [] }) };
  }
}

function listPreference(list: string, catalog: Catalog) {
  const name = listName(list, catalog);
  const stored = devicePreference(listMetaKey);
  const local = isRecord(stored) ? stored : {};
  const entry = Object.hasOwn(local, name) ? local[name] : undefined;
  const prior = isRecord(entry) ? entry : {};
  const definition = Object.values(catalog.lists).find(row => !row.deleted && row.name === name);
  const preferLocal = prior.deleted !== true && Object.hasOwn(prior, 'interest')
    && (!definition || (typeof prior.at === 'string' && Date.parse(prior.at) > Date.parse(definition.at)));
  const source = preferLocal ? prior : definition;
  const first = typeof source?.interest === 'string' ? source.interest : null;
  const full = source?.interests;
  const ids = Array.isArray(full) && (full[0] || null) === first ? full.filter(id => typeof id === 'string') : first ? [first] : [];
  return { name, local, prior, definition, ids };
}

export function filterState(screen: FilterScreen, preferences: FilterPreferences, catalog: Catalog, list?: string): FiltersDraft {
  const applied = preferences[screen];
  const ids = screen === 'list' && list ? listPreference(list, catalog).ids : applied.interestIds;
  return { ...applied, interestIds: confirmedPicks(ids, catalog) };
}

export function setFilters(
  screen: FilterScreen, patch: Partial<FiltersDraft>, preferences: FilterPreferences, catalog: Catalog, list?: string,
): FilterPreferences {
  const next = { ...preferences[screen], ...patch };
  const interestIds = confirmedPicks(next.interestIds, catalog);
  if (screen === 'list' && list && patch.interestIds) {
    const { name, local, prior, definition, ids } = listPreference(list, catalog);
    const before = confirmedPicks(ids, catalog);
    if (before.length !== interestIds.length || before.some((id, index) => id !== interestIds[index])) {
      const at = new Date().toISOString();
      const created = definition?.created ?? prior.created ?? at;
      try {
        writeStorage('local', listMetaKey, { ...local, [name]: { ...prior, created, at, interest: interestIds[0] ?? null, interests: interestIds } });
      } catch { /* The browser can refuse preference writes. */ }
    }
  }
  const updated = { ...preferences, [screen]: { interestIds: screen === 'list' ? [] : interestIds,
    venueIds: [...new Set(next.venueIds)].slice(0, 200), year: filterYear(next.year),
    ...(screen === 'search' && { show: next.show ?? 'all', listIds: [...new Set(next.listIds)] }) } };
  saveFilters(updated);
  return updated;
}

export function sortLoad(screen: FilterScreen): Sort {
  const value = devicePreference(sortKeys[screen]);
  if (value === 'best' || value === 'latest' || value === 'new') return value;
  return screen === 'foryou' || screen === 'search' ? 'best' : 'new';
}

export function sortSet(screen: FilterScreen, sort: Sort): Sort {
  try { writeStorage('local', sortKeys[screen], sort); }
  catch { /* The caller keeps the choice for this visit. */ }
  return sort;
}
