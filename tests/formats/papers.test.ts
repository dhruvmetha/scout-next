import { expect, test } from 'vitest';
import { mergePaperEdits, readPaperPair } from '../../src/data/formats/papers';

const encode = new TextEncoder();
const metaHeader = 'id,title,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url';
const metadata = encode.encode(metaHeader + '\na,Paper moon,,,,,,\n');
const stateHeader = 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed';
const emptyState = encode.encode(stateHeader);
const aliases = { interest: (name: string) => name };

test('joins the live state and all twelve owner fields with worker metadata', () => {
  const pair = readPaperPair(metadata, encode.encode(
    stateHeader + '\na,true,true,Shelf,Sketch,Models,true,https://example.invalid/moon,Paper=about,Stars,true,Later,true',
  ));

  expect(pair.layout).toBe(5);
  expect(pair.rows).toEqual([{
    id: 'a', title: 'Paper moon', arxiv_id: '', doi: '', source_ref: '', machine_strengths: '',
    machine_topics: '', machine_pdf_url: '', is_read: 'true', is_starred: 'true', user_lists: 'Shelf',
    user_notes: 'Sketch', theme_groups: 'Models', is_hidden: 'true', pdf_url: 'https://example.invalid/moon',
    match_strengths: 'Paper=about', topics_removed: 'Stars', pdf_removed: 'true', hide_reason: 'Later',
    is_passed: 'true',
  }]);
});

test('uses defaults for an absent state row and drops metadata rows without a title or id', () => {
  const pair = readPaperPair(encode.encode(
    metaHeader + '\na,Paper moon,,,,,,\nb, ,,,,,,\n,Untitled id,,,,,,\n',
  ), emptyState);

  expect(pair.rows).toMatchObject([{ id: 'a', is_read: 'false', is_starred: 'false', user_notes: '' }]);
});

test('reads a BOM, mixed line endings and quoted newlines with doubled quotes', () => {
  const pair = readPaperPair(
    encode.encode('\uFEFF' + metaHeader + '\r\na,"Paper\r\nmoon",,,,,,\n'),
    encode.encode('\uFEFF' + stateHeader + '\r\n\na,,,,"one\r\n""two""",,,,,,,,\n'),
  );

  expect(pair.rows).toMatchObject([{ title: 'Paper\r\nmoon', user_notes: 'one\r\n"two"' }]);
});

test.each(['id,title', metaHeader + ',is_starred'])('refuses unsupported metadata layout %s', (header) => {
  expect(() => readPaperPair(encode.encode(header), emptyState)).toThrow(/layout 5/i);
});

test('requires a live state file', () => {
  expect(() => readPaperPair(metadata, null)).toThrow(/missing/i);
  expect(() => readPaperPair(metadata, encode.encode(stateHeader.replace(/^id/, 'orphan_id')))).toThrow(/archive/i);
});

test.each([
  ['bad header', stateHeader.replace('is_read,', '')],
  ['a BOM after a blank line', '\n\uFEFF' + stateHeader],
  ['quoted header in one cell', '"' + stateHeader + '"'],
  ['short row', stateHeader + '\na,true'],
  ['long row', stateHeader + '\na,true,,,,,,,,,,,,extra'],
  ['duplicate id', stateHeader + '\na,true,,,,,,,,,,,\na,,,,,,,,,,,,'],
  ['empty id', stateHeader + '\n,true,,,,,,,,,,,'],
  ['padded id', stateHeader + '\n a,true,,,,,,,,,,,'],
  ['NUL', stateHeader + '\na,,,,x\0,,,,,,,,'],
  ['unclosed quote', stateHeader + '\na,,,,"open'],
  ['quote in an unquoted cell', stateHeader + '\na,,,,x"y,,,,,,,,'],
  ['space after a closing quote', stateHeader + '\na,,,,"x" ,,,,,,,,'],
  ['bare carriage return', stateHeader + '\ra,true,,,,,,,,,,,'],
])('refuses state with %s', (_rule, state) => {
  expect(() => readPaperPair(metadata, encode.encode(state))).toThrow(/papers_state\.csv/);
});

test.each([
  ['no header', '\n'],
  ['missing required column', metaHeader.replace('title,', '')],
  ['empty header name', metaHeader + ','],
  ['duplicate header', metaHeader + ',title'],
  ['wrong width', metaHeader + '\na,Paper moon'],
  ['duplicate id', metaHeader + '\na,Paper moon,,,,,,\na,Paper sun,,,,,,'],
])('refuses metadata with %s', (_rule, header) => {
  expect(() => readPaperPair(encode.encode(header), emptyState)).toThrow(/papers_database\.csv/);
});

test('refuses invalid UTF-8', () => {
  expect(() => readPaperPair(metadata, Uint8Array.of(0xff))).toThrow(/papers_state\.csv/);
});

test.each([
  ['metadata', 16, /papers_database\.csv/],
  ['state', 4, /papers_state\.csv/],
] as const)('enforces the %s byte cap', (file, mib, error) => {
  const tooLarge = new Uint8Array(mib * 1024 * 1024 + 1);
  expect(() => file === 'metadata' ? readPaperPair(tooLarge, emptyState) : readPaperPair(metadata, tooLarge))
    .toThrow(error);
});

test('merges on the latest pair and writes only state, keeping worker rows and their bytes', () => {
  const remoteMetadata = encode.encode(metaHeader + '\r\na,Revised moon,,,,,,\r\nb,New sun,,,,,,\r\n');
  const files = new Map([
    ['papers_database.csv', remoteMetadata],
    ['papers_state.csv', encode.encode(stateHeader + '\na,,true,,,,,,,,,,\nb,,,,Worker note,,,,,,,,')],
  ]);
  const loaded = readPaperPair(metadata, emptyState);
  const pair = readPaperPair(remoteMetadata, files.get('papers_state.csv') ?? null);
  const result = mergePaperEdits(pair, new Map(loaded.rows.map((row) => [row.id, row])),
    new Map([['a', { is_read: 'true', is_starred: 'false' }], ['b', {}]]), aliases);
  files.set(result.file, result.bytes);

  expect(result.file).toBe('papers_state.csv');
  expect(result.included).toEqual(new Map([['a', { is_read: 'true' }]]));
  expect(files.get('papers_database.csv')).toEqual(remoteMetadata);
  expect(readPaperPair(remoteMetadata, result.bytes).rows).toMatchObject([
    { id: 'a', title: 'Revised moon', is_read: 'true', is_starred: 'true' },
    { id: 'b', title: 'New sun', user_notes: 'Worker note' },
  ]);
});

test('keeps old orphans and writes pending edits to a removed paper as orphan state', () => {
  const pair = readPaperPair(metadata, encode.encode(stateHeader + '\nold,,,,Keep me,,,,,,,,'));
  const edits = new Map([['gone', { is_starred: 'true' }]]);
  const result = mergePaperEdits(pair, new Map(), edits, aliases);

  expect(result.included).toEqual(edits);
  expect(result.bytes).toEqual(encode.encode(
    stateHeader + '\r\ngone,,true,,,,,,,,,,\r\nold,,,,Keep me,,,,,,,,\r\n',
  ));
});

test('writes sparse state in UTF-16 order with exact quoting, empty defaults and CRLF', () => {
  const pair = readPaperPair(metadata, encode.encode(stateHeader + '\na,false,false,,,,,,,,,,'));
  const result = mergePaperEdits(pair, new Map(), new Map([
    ['\uE000', { user_notes: 'trailing ', is_starred: 'false' }],
    ['\u{10000}', { user_notes: '\uFEFF' }],
    ['Z', { user_notes: ' "moon",\r\nlight' }],
  ]), aliases);

  expect(result.bytes).toEqual(encode.encode(
    stateHeader + '\r\nZ,,,," ""moon"",\r\nlight",,,,,,,,\r\n'
    + '\u{10000},,,,"\uFEFF",,,,,,,,\r\n\uE000,,,,"trailing ",,,,,,,,\r\n',
  ));
});

test('applies additions and removals to remote lists, topics and removed topics', () => {
  const pair = readPaperPair(metadata, encode.encode(
    stateHeader + '\na,,, A |Remote,,Old topic|Remote topic,,,,Old removal|Remote removal,,,',
  ));
  const baseline = new Map([['a', {
    user_lists: ' A ', theme_groups: 'Old topic', topics_removed: 'Old removal',
  }]]);
  const edits = new Map([['a', {
    user_lists: 'Local', theme_groups: ' Local topic ', topics_removed: 'Local removal',
  }]]);
  const result = mergePaperEdits(pair, baseline, edits, aliases);

  expect(readPaperPair(metadata, result.bytes).rows).toMatchObject([{
    user_lists: 'Remote|Local', theme_groups: 'Remote topic|Local topic',
    topics_removed: 'Remote removal|Local removal',
  }]);
});

test('changes strengths per interest under current names and preserves remote entries', () => {
  const pair = readPaperPair(metadata, encode.encode(
    stateHeader + '\na,,,,,,,,Old=partly|Elsewhere=future|Drop=partly,,,,',
  ));
  const baseline = new Map([['a', { match_strengths: 'Old=partly|Drop=partly' }]]);
  const edits = new Map([['a', { match_strengths: 'Old=about|Current=none' }]]);
  const result = mergePaperEdits(pair, baseline, edits, {
    interest: (name) => name === 'Old' ? 'Current' : name,
  });

  expect(readPaperPair(metadata, result.bytes).rows).toMatchObject([
    { match_strengths: 'Current=none|Elsewhere=future' },
  ]);
});

test('applies the loaded list names after merging, including untouched orphan state', () => {
  const pair = readPaperPair(metadata, encode.encode(stateHeader + '\nold,,,Former|Current|Deleted,,,,,,,,,'));
  const result = mergePaperEdits(pair, new Map(), new Map(), {
    ...aliases,
    list: (name) => name === 'Former' ? 'Current' : name === 'Deleted' ? null : name,
  });

  expect(result.bytes).toEqual(encode.encode(stateHeader + '\r\nold,,,Current,,,,,,,,,\r\n'));
  expect(result.included.size).toBe(0);
});

test('acknowledges an edit already present remotely', () => {
  const pair = readPaperPair(metadata, encode.encode(stateHeader + '\na,true,,,,,,,,,,,'));
  const edits = new Map([['a', { is_read: 'true' }]]);

  expect(mergePaperEdits(pair, new Map(), edits, aliases).included).toEqual(edits);
});

test('refuses a merged state over its byte cap', () => {
  const pair = readPaperPair(metadata, emptyState);
  const edits = new Map([['a', { user_notes: 'é'.repeat(2 * 1024 * 1024) }]]);

  expect(() => mergePaperEdits(pair, new Map(), edits, aliases)).toThrow(/papers_state\.csv/);
});
