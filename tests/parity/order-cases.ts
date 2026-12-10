export type OrderCase = {
  name: string;
  files: Record<string, string>;
  clock: string;
  preferences: Record<string, string>;
  sort: 'best' | 'latest' | 'new';
  query: string;
  filters: { interest?: string[]; venue?: string[]; show?: 'read' };
  classicIds: string[];
  nextIds?: string[];
} & ({ screen: 'list'; listName: string } | { screen: 'foryou' | 'following' | 'search' });

const now = '2026-12-10T00:00:00Z';
const interest = 'Paper models';
const author = 'Mira Example';
const listName = 'Model notes';
const listTime = '2026-12-08T00:00:00Z';

function csv(header: string, rows: Record<string, string>[]) {
  const fields = header.split(',');
  return [header, ...rows.map(row => fields.map(field => row[field] ?? '').join(',')), ''].join('\r\n');
}

function library(rows: Record<string, string>[], state: Record<string, string>[] = []) {
  return {
    'papers_database.csv': csv(
      'id,title,authors,venue,publishing_date,date_found,arxiv_id,matched_interests,machine_strengths,headline,summary,relevance_tier,residual_score,source_ref,doi,machine_topics,machine_pdf_url',
      rows,
    ),
    'papers_state.csv': csv(
      'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed',
      state,
    ),
    'interests_database.csv': 'interest_name,category,relevance_mapping,status,related_to,discovered_from,date_added,date_updated,notes,aliases\r\n'
      + 'Paper models,Methods,definitely,confirmed,,,,,,\r\n'
      + 'Paper structures,Methods,probably,confirmed,,,,,,\r\n',
  };
}

const october = { authors: author, venue: 'CoRL 2026', publishing_date: 'Oct 2026', matched_interests: interest };
const tie = { ...october, date_found: '2026-11-02', machine_strengths: 'Paper models=about' };
const ties = [
  { ...tie, id: 'z-fold', title: 'Paper stars', arxiv_id: '2610.99002' },
  { ...tie, id: 'a-fold', title: 'Paper moons', arxiv_id: '2610.99001' },
];
const partial = { id: 'year-fold', title: 'Paper kites', authors: author, venue: 'ICRA 2026',
  publishing_date: '2026', date_found: '2026-12-01', matched_interests: 'Paper structures' };
const feedRows = [
  ...ties, partial,
  { id: 'alias-fold', title: 'Paper boats', authors: 'M. Example', venue: 'CoRL 2026' },
  { ...tie, id: 'passed-fold', title: 'Paper cranes' },
  { ...tie, id: 'hidden-fold', title: 'Paper planes' },
];
const feedState = [
  { id: 'alias-fold', is_read: 'true', user_lists: 'To read' },
  { id: 'hidden-fold', is_hidden: 'true' },
  { id: 'passed-fold', is_passed: 'true' },
];
const feedFiles = {
  ...library(feedRows, feedState),
  'people_database.csv': 'person_key,display_name,status,aliases,openalex_ids,discovered_from,date_added,date_updated,notes,episode\r\n'
    + 'mira-example,Mira Example,confirmed,M. Example,,manual,2026-12-03,2026-12-03,,0123456789abcdef\r\n',
};
const longFeedFiles = library([
  ...feedRows,
  ...Array.from({ length: 28 }, (_, index) => ({
    id: `tail-${String(index + 1).padStart(2, '0')}`, title: 'Paper shapes', date_found: '2026-01-01', matched_interests: interest,
  })).reverse(),
], feedState);
const listFiles = {
  ...library([...ties, partial, { id: 'near-fold', title: 'Paper boxes', matched_interests: interest, source_ref: 'quickread:example:near:a-fold' }],
    ['a-fold', 'year-fold', 'z-fold'].map(id => ({ id, user_lists: listName }))),
  'reading_lists.json': JSON.stringify({ schema: 1, lists: {
    'list-example': { name: listName, names: [listName], created: listTime, at: listTime, interest: null, deleted: false },
  } }) + '\n',
};
const searchFiles = library([
  { ...october, id: 'a-comet', title: 'Paper comets', date_found: '2026-11-01', arxiv_id: '2610.99001', machine_strengths: 'Paper models=partly' },
  { ...tie, id: 'z-comet', title: 'Paper trails', arxiv_id: '2610.99002', headline: 'Paper comets' },
  { id: 'stored-tier', title: 'Paper tables', venue: 'ICRA 2026', relevance_tier: 'definitely' },
  { id: 'adjusted', title: 'Paper chairs', venue: 'ICRA 2026', publishing_date: '2026', date_found: '2026-12-01',
    summary: 'Paper comets', relevance_tier: 'mildly', residual_score: '1' },
], [{ id: 'z-comet', is_read: 'true' }]);

const defaults = { clock: now, preferences: {}, query: '', filters: {} };
const forYou = { ...defaults, screen: 'foryou', files: feedFiles } as const;
const following = { ...defaults, screen: 'following', files: feedFiles } as const;
const list = {
  ...defaults, screen: 'list', listName, files: listFiles,
  preferences: { scholar_list_meta_v1: JSON.stringify({ [listName]: { created: listTime, at: listTime, added: { 'a-fold': listTime } } }) },
} as const;
const search = { ...defaults, screen: 'search', files: searchFiles } as const;

export const orderCases: OrderCase[] = [
  { ...forYou, name: 'For you Best with a selected interest breaks a release tie by ID', sort: 'best',
    filters: { interest: [interest] }, classicIds: ['a-fold', 'z-fold'] },
  { ...forYou, name: 'For you Latest uses the arXiv number within a release month', sort: 'latest',
    classicIds: ['z-fold', 'a-fold', 'year-fold'] },
  { ...forYou, name: 'For you Recently added keeps the full order past 30', sort: 'new', files: longFeedFiles,
    classicIds: [
      'year-fold', 'z-fold', 'a-fold',
      'tail-01', 'tail-02', 'tail-03', 'tail-04', 'tail-05', 'tail-06', 'tail-07', 'tail-08', 'tail-09', 'tail-10',
      'tail-11', 'tail-12', 'tail-13', 'tail-14', 'tail-15', 'tail-16', 'tail-17', 'tail-18', 'tail-19', 'tail-20',
      'tail-21', 'tail-22', 'tail-23', 'tail-24', 'tail-25', 'tail-26', 'tail-27', 'tail-28',
    ] },
  { ...following, name: 'Following Best retains a saved and read alias match', sort: 'best',
    classicIds: ['a-fold', 'z-fold', 'year-fold', 'alias-fold'] },
  { ...following, name: 'Following Latest applies the venue filter before sorting', sort: 'latest',
    filters: { venue: ['CoRL'] }, classicIds: ['z-fold', 'a-fold', 'alias-fold'] },
  { ...following, name: 'Following Recently added breaks a discovery and release tie by ID', sort: 'new',
    classicIds: ['year-fold', 'a-fold', 'z-fold', 'alias-fold'] },
  { ...list, name: 'List members Best breaks a release tie by ID', sort: 'best', classicIds: ['a-fold', 'z-fold', 'year-fold'] },
  { ...list, name: 'List members Latest follows release dates', sort: 'latest', classicIds: ['z-fold', 'a-fold', 'year-fold'] },
  { ...list, name: 'List members Recently added puts membership time ahead of discovery', sort: 'new',
    classicIds: ['a-fold', 'year-fold', 'z-fold'] },
  { ...search, name: 'Search Best gives a title and a takeaway match the same word score', sort: 'best', query: 'comets',
    classicIds: ['z-comet', 'a-comet', 'adjusted'], nextIds: ['a-comet', 'z-comet', 'adjusted'] },
  { ...search, name: 'Search Best puts selected strength before an exact title in classic', sort: 'best', query: 'Paper comets',
    filters: { interest: [interest] }, classicIds: ['z-comet', 'a-comet'], nextIds: ['a-comet', 'z-comet'] },
  { ...search, name: 'Search Best excludes an exact title outside the filters', sort: 'best', query: 'Paper comets',
    filters: { show: 'read' }, classicIds: ['z-comet'] },
  { ...search, name: 'Search Latest keeps chronology for an exact title', sort: 'latest', query: 'Paper comets',
    classicIds: ['z-comet', 'a-comet', 'adjusted'] },
  { ...search, name: 'Search Recently added keeps discovery order for an exact title', sort: 'new', query: 'Paper comets',
    classicIds: ['adjusted', 'z-comet', 'a-comet'] },
  { ...search, name: 'Search Best with an empty query uses scores without confirmed matches', sort: 'best',
    filters: { venue: ['ICRA'] }, classicIds: ['adjusted', 'stored-tier'] },
];
