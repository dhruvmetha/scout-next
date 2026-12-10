import { readStorage, writeStorage } from '../platform/storage';
import type { Catalog, Paper } from './catalog';
import { confirmedPicks } from './filters';
import { machineLanes, resolveListName } from './formats/lists';
import type { NotesIndex } from './formats/notes';
import { mergeUploadBrief } from './formats/upload-state';
import { isRecord } from './json';
import { bestOrder, canonicalInterest, dynamicRelevance, publicationParts, strengthView } from './ranking';
import { venueOf } from './venues';

type DirectorySort = { by: 'created' | 'updated' | 'name'; dir: 'asc' | 'desc' };
type PaperSort = 'best' | 'latest' | 'new';
const defaultSort: DirectorySort = { by: 'created', dir: 'asc' };
const sortKey = 'scholar_list_sort';
const orderKey = 'scholar_list_order';
const orderWire = { best: 'best', latest: 'published', new: 'added' } as const;

export function directorySortLoad(): DirectorySort {
  try {
    const value = readStorage('local', sortKey);
    if (isRecord(value) && (value.by === 'created' || value.by === 'updated' || value.by === 'name')
      && (value.dir === 'asc' || value.dir === 'desc')) return { by: value.by, dir: value.dir };
  } catch { /* Storage may be unavailable or invalid. */ }
  return { ...defaultSort };
}

export function directorySortSet(change: Partial<DirectorySort>): DirectorySort {
  const current = directorySortLoad();
  const by = change.by ?? current.by;
  const dir = change.dir ?? (by === current.by ? current.dir : by === 'name' ? 'asc' : 'desc');
  const sort = { by, dir };
  try { writeStorage('local', sortKey, sort); }
  catch { /* The caller keeps the choice for this visit. */ }
  return sort;
}

export function directoryOrderLoad(): PaperSort {
  try {
    const value = readStorage('local', orderKey);
    if (value === orderWire.latest) return 'latest';
    if (value === orderWire.new) return 'new';
  } catch { /* Storage may be unavailable or invalid. */ }
  return 'best';
}

export function directoryOrderSet(sort: PaperSort): PaperSort {
  try { writeStorage('local', orderKey, orderWire[sort]); }
  catch { /* The caller keeps the choice for this visit. */ }
  return sort;
}

type Group = { key: string; label: string; paperIds: string[]; section: 'lists' | 'auto';
  locked?: true; created?: string };
type GroupInputs = Pick<NotesIndex, 'reading' | 'uploads' | 'lists'> & {
  owner?: boolean;
  notes?: Pick<NotesIndex, 'papers'> | 'locked';
  sort?: DirectorySort;
  pendingUploadRemovals?: ReadonlySet<string>;
  listEvidence?: Readonly<Record<string, { filled: boolean; gone: boolean }>>;
  // Carry each legacy list's first observed creation date across refreshes.
  firstSeen?: ReadonlyMap<string, string>;
};

const readingList = 'To read';
const tiers = { definitely: 0, probably: 1, mildly: 2 };
type Tier = keyof typeof tiers;
const visible = (paper: Paper) => paper.is_hidden !== 'true';
const newestFound = (a: Paper, b: Paper) => (b.date_found ?? '').localeCompare(a.date_found ?? '');
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function directoryGroups(catalog: Catalog, inputs: GroupInputs = {}): Group[] {
  const { owner, sort = defaultSort, notes } = inputs;
  const shown = catalog.papers.filter(visible);
  const hidden = catalog.papers.filter(paper => !visible(paper));
  const shownById = new Map(shown.map(paper => [paper.id, paper]));
  const definitions = new Map(Object.entries(catalog.lists).filter(([, row]) => !row.deleted)
    .map(([id, row]) => [row.name, { ...row, id }]));
  const legacy = new Map(owner ? Object.entries(inputs.lists ?? {}) : []);
  const names = new Map([...definitions.keys()].map(name => [name, [] as Paper[]]));
  for (const [name, entry] of legacy) {
    if (!entry.deleted && name && !name.includes('|') && resolveListName(catalog.lists, name) === name
      && !names.has(name)) names.set(name, []);
  }
  const saved: Paper[] = [];
  for (const paper of [...shown, ...hidden]) {
    const memberships = new Set((paper.user_lists ?? '').split('|').filter(Boolean)
      .map(name => resolveListName(catalog.lists, name)));
    let kept = false;
    for (const name of memberships) {
      if (name === null || machineLanes.includes(name)) continue;
      const members = names.get(name);
      if (members) members.push(paper);
      else names.set(name, [paper]);
      kept = true;
    }
    if (visible(paper) && (kept || paper.is_starred === 'true')) saved.push(paper);
  }

  const uploads = (owner ? Object.entries(inputs.uploads ?? {}) : [])
    .filter(([, upload]) => !upload.deleted)
    .sort(([, a], [, b]) => (b.added ?? '').localeCompare(a.added ?? ''));
  const uploaded = uploads.map(([id, row]): Paper => ({
    id, title: row.title || 'Untitled PDF', date_found: (row.added ?? '').slice(0, 10),
    is_read: row.read ? 'true' : 'false',
  }));
  const uploadIds = new Map<string, string>();
  for (const [name, def] of definitions) {
    const ancestors = new Set<string>();
    for (let id: string | undefined = def.id; id && !ancestors.has(id); id = catalog.lists[id]?.restores) {
      ancestors.add(id);
      uploadIds.set(id, name);
    }
  }

  const orderedLists = [...names].filter(([name]) => name !== readingList && !machineLanes.includes(name))
    .map(([name, members]) => {
      const definition = definitions.get(name);
      const legacyEntry = legacy.get(name);
      const metadata = definition ?? (legacyEntry?.deleted ? undefined : legacyEntry);
      const dates = members.map(row => row.date_found).filter(Boolean).sort();
      const created = metadata?.created || (inputs.firstSeen?.get(name) ?? dates[0] ?? '');
      const updated = metadata?.created ? metadata.at || metadata.created : dates.at(-1) ?? '';
      const key = definition ? 'list-id-' + definition.id : 'list-name-' + name;
      return { name, key, created, updated, members };
    });
  const sortValue = (row: typeof orderedLists[number]) => sort.by === 'name' ? row.name.toLowerCase() : row[sort.by];
  orderedLists.sort((a, b) => {
    const x = sortValue(a), y = sortValue(b);
    return (x < y ? -1 : x > y ? 1 : a.name.localeCompare(b.name)) * (sort.dir === 'asc' ? 1 : -1);
  });

  const uploadMembers = new Map<string, string[]>();
  const evidence = inputs.listEvidence ?? {};
  for (const [id, upload] of uploads) {
    if (inputs.pendingUploadRemovals?.has(id)) continue;
    const lists = new Map<string, NonNullable<typeof upload.lists>[string]>();
    for (const [stored, entry] of Object.entries(upload.lists ?? {})) {
      const name = entry.listId ? uploadIds.get(entry.listId) : resolveListName(catalog.lists, stored);
      if (!name || name === readingList) continue;
      if (!definitions.has(name) && Object.hasOwn(evidence, name) && evidence[name]?.gone) continue;
      lists.set(name, mergeUploadBrief(lists.get(name), entry) ?? entry);
    }
    const held = [...lists].filter(([, entry]) => entry.on).map(([name]) => name);
    if (upload.toRead) held.push(readingList);
    for (const name of held) {
      const members = uploadMembers.get(name) ?? [];
      members.push(id);
      uploadMembers.set(name, members);
    }
  }
  const listGroup = (key: string, label: string, name: string, members: Paper[]): Group => ({
    key, label, section: 'lists', paperIds: [
      ...members.filter(visible).map(paper => paper.id), ...(uploadMembers.get(name) ?? []),
      ...members.filter(paper => !visible(paper)).map(paper => paper.id),
    ],
  });
  const groups: Group[] = [];
  if (owner || names.has(readingList)) {
    groups.push(listGroup('to-read', 'Reading list', readingList, names.get(readingList) ?? []));
  }
  for (const { name, key, members, created } of orderedLists) {
    groups.push({ ...listGroup(key, name, name, members), created });
  }

  const readingOrder = (a: Paper, b: Paper) => tiers[dynamicRelevance(a, catalog)] - tiers[dynamicRelevance(b, catalog)]
    || (Number.parseInt(b.publishing_date ?? '') || 0) - (Number.parseInt(a.publishing_date ?? '') || 0) || newestFound(a, b);
  const add = (key: string, label: string, papers: Paper[], always = false) => {
    if (always || papers.length) groups.push({ key, label, paperIds: papers.map(paper => paper.id), section: 'auto' });
  };
  add('read', 'Read', [...shown, ...uploaded].filter(paper => paper.is_read === 'true').sort(readingOrder));
  if (owner) add('review', 'To review', uploaded, true);
  if (!catalog.papers.length) return groups;

  const progress = owner ? Object.entries(inputs.reading ?? {}).flatMap(([id, row]) => {
    const paper = shownById.get(id);
    return paper && paper.is_read !== 'true' && !row.done && (row.pos ?? 0) >= 2 ? [{ paper, at: row.at ?? '' }] : [];
  }).sort((a, b) => b.at.localeCompare(a.at)).map(({ paper }) => paper) : [];
  add('progress', 'In progress', progress);
  add('manual', 'Added by you', shown.filter(paper => /\bmanual\b/.test(paper.source_mode ?? '')).sort(newestFound));
  add('saved', 'Saved', saved);
  if (owner && notes === 'locked') groups.push({
    key: 'noted', label: 'Notes & highlights', paperIds: [], section: 'auto', locked: true,
  });
  else if (owner && typeof notes === 'object') add('noted', 'Notes & highlights', shown.filter(({ id }) => {
    const count = notes.papers[id];
    return count && (count.h || count.c || count.g || count.d);
  }).sort(readingOrder));
  if (owner) {
    add('hidden', 'Hidden', hidden.sort(readingOrder));
    add('passed', 'Passed', shown.filter(paper => paper.is_passed === 'true').sort(readingOrder));
  }
  // All papers retains the older date key, where a bare year and January tie.
  const allDate = (paper: Paper) => {
    const text = (paper.publishing_date ?? '').trim().toLowerCase();
    const match = /^([a-z]+)\s+(\d{4})$/.exec(text);
    return match ? Number(match[2]) * 12 + Math.max(0, months.indexOf(match[1] ?? '')) : (Number.parseInt(text) || 0) * 12;
  };
  add('all', 'All papers', shown.sort((a, b) => allDate(b) - allDate(a)
    || tiers[dynamicRelevance(a, catalog)] - tiers[dynamicRelevance(b, catalog)] || a.title.localeCompare(b.title)));
  return groups;
}

type DrillDown = { kind: 'top' } | { kind: 'interest'; name: string } | { kind: 'venue'; name: string; year?: number };
type DrillDownOptions = { sort?: PaperSort; query?: string; relevance?: Tier | 'all'; interestIds?: readonly string[] };

export function directoryPapers(catalog: Catalog, route: DrillDown, options: DrillDownOptions = {}) {
  const { sort = 'best', relevance = 'all', query = '', interestIds = [] } = options;
  let papers = catalog.papers.filter(paper => visible(paper) && paper.is_read !== 'true');
  const editions: { year: number; count: number }[] = [];
  let edition: number | null = null;
  let editionTotal = 0;
  let title = 'Top Papers';
  if (route.kind === 'top') {
    papers = papers.filter(paper => dynamicRelevance(paper, catalog) === 'definitely');
  } else if (route.kind === 'interest') {
    title = canonicalInterest(route.name, catalog.interests);
    papers = papers.filter(paper => strengthView(paper, catalog).matches.includes(title));
  } else {
    title = route.name;
    const matches = papers.map(paper => ({ paper, venue: venueOf(paper) })).filter(row => row.venue.name === route.name);
    editionTotal = matches.length;
    const counts = new Map<number, number>();
    for (const { venue: { year } } of matches) {
      if (year !== null) counts.set(year, (counts.get(year) ?? 0) + 1);
    }
    editions.push(...[...counts].sort(([a], [b]) => b - a).map(([year, count]) => ({ year, count })));
    edition = route.year && counts.has(route.year) ? route.year : null;
    if (edition !== null) title += ' ' + String(edition);
    papers = matches.filter(({ venue }) => edition === null || venue.year === edition).map(({ paper }) => paper);
  }

  const tierById = new Map(papers.map(paper => [paper.id, dynamicRelevance(paper, catalog)]));
  const relevanceCounts = route.kind === 'top' ? null : { all: papers.length, definitely: 0, probably: 0, mildly: 0 };
  if (relevanceCounts) for (const tier of tierById.values()) relevanceCounts[tier]++;
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  papers = papers.filter(paper => {
    if (relevanceCounts && relevance !== 'all' && tierById.get(paper.id) !== relevance) return false;
    const text = [paper.headline, paper.title, paper.authors, paper.venue].join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  });
  if (sort === 'best') {
    papers = bestOrder(papers, catalog, confirmedPicks(interestIds, catalog))
      .sort((a, b) => tiers[tierById.get(a.id) ?? 'mildly'] - tiers[tierById.get(b.id) ?? 'mildly']);
  } else {
    const pub = new Map(papers.map(paper => {
      const date = publicationParts(paper.publishing_date);
      return [paper, date ? date.year * 100 + date.month : 0] as const;
    }));
    const publication = (a: Paper, b: Paper) => (pub.get(b) ?? 0) - (pub.get(a) ?? 0);
    papers.sort(sort === 'latest' ? (a, b) => publication(a, b) || newestFound(a, b)
      : (a, b) => newestFound(a, b) || publication(a, b));
  }
  return { ids: papers.map(paper => paper.id), title, relevanceCounts, edition, editions, editionTotal };
}
