import { expect, test, vi } from 'vitest';
import { ok } from 'node:assert/strict';
import { canonicalJson } from '../../src/data/canonical-json';
import { fixtureGit } from '../../src/data/fixture-git';
import { githubReader, type GitHubRequest } from '../../src/data/github';
import { readListDefinitions, mergeListDefinitions } from '../../src/data/formats/lists';
import {
  readDailyCurrent, readDailyLedger, mergeDailyLedgers, saveDailyBundle, undoDailyValues,
  type DailyLedger,
} from '../../src/data/formats/daily';

const at = '2001-02-03T00:00:00Z';
const list = { name: 'A', names: ['A'], created: at, at, interest: null, deleted: false };
const listText = JSON.stringify({ schema: 1, lists: { 'list-a': list } }) + '\n';
const manifest = {
  blocked: [],
  day: '2001-02-03',
  generated_at: at,
  handled_sha256: '9a55af86540564011503656358a9eba0046d507acb9a32b5717c86a90a2f4ecd',
  library_commit: '1'.repeat(40),
  schema: 1,
  sections: [{ interest: 'Models', level: 'probably', cards: [{ slot: 'b'.repeat(32), pool: 'a'.repeat(64), paper: 'paper-a' }] }],
  generation: 'bda1496b7628745f5e556dbf216e4a0384a129fb1ce189c7cd7dbd87b606d536',
};
const id = '00000000-0000-0000-0000-000000000001';
const otherId = '00000000-0000-0000-0000-000000000002';
const decision = {
  paper: 'paper-a',
  pool: 'a'.repeat(64),
  kind: 'save' as const,
  at,
  predecessor: null,
  card: { day: '2001-02-03', interest: 'Models', slot: 'b'.repeat(32), position: 0 },
  delta: { fields: {}, lists: [{ id: 'list-a', name: 'A', before: false, after: true, added_at: at }] },
};
const ledger: DailyLedger = { schema: 1, operations: { [id]: decision }, undone: [] };

test('reading lists retain stable ids and exact wire bytes', () => {
  expect(readListDefinitions(listText)).toEqual({ 'list-a': list });
  expect(mergeListDefinitions(listText, new Map()).text).toBe(listText);
  expect(readListDefinitions(null)).toEqual({});
});

test('one invalid list name rejects the whole file', () => {
  const text = JSON.stringify({ schema: 1, lists: { a: list, b: { ...list, name: 'Random picks', names: ['Random picks'] } } });
  expect(() => readListDefinitions(text)).toThrow();
});

test('a legacy interest change replaces a stale full choice', () => {
  const text = JSON.stringify({ schema: 1, lists: { a: { ...list, interest: 'New', interests: ['Old', 'Extra'] } } });
  expect(readListDefinitions(text).a?.interests).toEqual(['New']);
});

test('a rename merges name history without reverting a newer remote interest choice', () => {
  const remote = { ...list, name: 'Remote', names: ['A', 'Remote'], interest: 'Models', at: '2001-02-04' };
  const text = JSON.stringify({ schema: 1, lists: { a: remote } });
  const edits = new Map([['a', { was: list, now: { ...list, name: 'Local', names: ['A', 'Local'] } }]]);
  expect(mergeListDefinitions(text, edits).lists.a).toEqual({
    ...remote, name: 'Local', names: ['A', 'Remote', 'Local'],
  });
});

test('a remote tombstone defeats a stale rename', () => {
  const dead = { ...list, deleted: true };
  const edits = new Map([['a', { was: list, now: { ...list, name: 'New', names: ['A', 'New'] } }]]);
  expect(mergeListDefinitions(JSON.stringify({ schema: 1, lists: { a: dead } }), edits).lists.a).toEqual(dead);
});

test('a reserved name can be restored through a tombstone ancestor', () => {
  const dead = { ...list, deleted: true };
  const text = JSON.stringify({ schema: 1, lists: { a: dead, b: { ...dead, restores: 'a' } } });
  expect(() => mergeListDefinitions(text, new Map([['c', { was: null, now: list }]]))).toThrow();
  const restored = { ...list, restores: 'b' };
  expect(mergeListDefinitions(text, new Map([['c', { was: null, now: restored }]])).lists.c).toEqual(restored);
});

test('concurrent legacy migration keeps the existing id', () => {
  const now = { ...list, interest: 'Models', interests: ['Models', 'Writing'] };
  expect(mergeListDefinitions(listText, new Map([['local', { was: null, now }]])).lists).toEqual({ 'list-a': now });
});

test('canonical JSON sorts object keys, omits undefined properties and preserves array order', () => {
  const value = { z: undefined, b: [2, 1, { z: undefined, b: 2, a: 1 }], a: { 2: 'two', 10: 'ten' } };
  expect(canonicalJson(value)).toBe('{"a":{"10":"ten","2":"two"},"b":[2,1,{"a":1,"b":2}]}');
});

test('the worker generation hashes compact JSON with sorted keys', async () => {
  const { generation, day, ...rest } = manifest;
  await expect(readDailyCurrent(JSON.stringify({ generation, ...rest, day }))).resolves.toEqual(manifest);
});

test('a valid-looking edit invalidates the worker generation', async () => {
  await expect(readDailyCurrent(JSON.stringify({ ...manifest, day: '2001-02-04' }))).rejects.toThrow('generation');
});

test.each([
  ['duplicate key', '"schema":1,"sch\\u0065ma":1'],
  ['decimal', '"schema":1.0'],
  ['exponent', '"schema":1e0'],
])('strict Daily JSON rejects a %s', async (_rule, replacement) => {
  await expect(readDailyCurrent(JSON.stringify(manifest).replace('"schema":1', replacement))).rejects.toThrow('Daily');
  expect(() => readDailyLedger(JSON.stringify(ledger).replace('"schema":1', replacement))).toThrow('Daily');
});

test('union refuses two valid Daily ledgers whose combined UTF-8 bytes exceed 4 MiB', () => {
  const largeDecision = {
    ...decision, delta: { fields: {}, lists: Array.from({ length: 7_000 }, (_, i) => ({
      id: String(i), name: '界'.repeat(100), before: false, after: true, added_at: at,
    })) },
  };
  const left = readDailyLedger(JSON.stringify({ ...ledger, operations: { [id]: largeDecision } }));
  const right = readDailyLedger(JSON.stringify({ ...ledger, operations: { [otherId]: largeDecision } }));
  expect(() => mergeDailyLedgers(left, right)).toThrow('4 MiB');
});

test('a Daily ledger preserves observed predecessors', () => {
  const operation = { ...decision, predecessor: otherId, predecessors: [otherId] };
  const doc = { ...ledger, operations: { [id]: operation } };
  expect(readDailyLedger(JSON.stringify(doc))).toEqual(doc);
  expect(readDailyLedger(null)).toEqual({ schema: 1, operations: {}, undone: [] });
});

test('an inconsistent predecessor set rejects the Daily ledger', () => {
  const doc = { ...ledger, operations: { [id]: { ...decision, predecessor: otherId, predecessors: [] } } };
  expect(() => readDailyLedger(JSON.stringify(doc))).toThrow();
});

test('ledgers union operations and sort and deduplicate their retractions', () => {
  const other = { ...decision, predecessor: id };
  const left = { ...ledger, undone: [otherId] };
  const right: DailyLedger = { schema: 1, operations: { [id]: decision, [otherId]: other }, undone: [otherId, id] };
  expect(mergeDailyLedgers(left, right)).toEqual({
    schema: 1, operations: { [id]: decision, [otherId]: other }, undone: [id, otherId],
  });
});

test('an operation UUID with different content cannot be merged', () => {
  expect(() => mergeDailyLedgers(ledger, { ...ledger, operations: { [id]: { ...decision, kind: 'read' } } })).toThrow('Conflicting');
});

test('Undo preserves membership owned by a surviving Daily decision', () => {
  const fork = { ...ledger, operations: { ...ledger.operations, [otherId]: decision } };
  const values = { user_lists: 'A' };
  expect(undoDailyValues(id, fork, values, readListDefinitions(listText))).toEqual(values);
});

const statePath = 'papers_state.csv';
const ledgerPath = 'daily_handled.json';
const paperPath = 'papers_database.csv';
const listsPath = 'reading_lists.json';
const metadata = 'id,title,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url\r\npaper-a,Folding moons,,,,,,\r\n';
const stateHeader = 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed\r\n';
const originalState = stateHeader + 'paper-a,,,B,,,,,,,,,\r\n';
const renamed = { ...list, name: 'Renamed', names: ['A', 'Renamed'] };
const savedState = stateHeader + 'paper-a,,,B|Renamed,,,,,,,,,\r\n';
const savedLedger = '{"operations":{"00000000-0000-0000-0000-000000000001":{"at":"2001-02-03T00:00:00Z",'
  + '"card":{"day":"2001-02-03","interest":"Models","position":0,"slot":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},'
  + '"delta":{"fields":{},"lists":[{"added_at":"2001-02-03T00:00:00Z","after":true,"before":false,"id":"list-a","name":"A"}]},'
  + '"kind":"save","paper":"paper-a","pool":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",'
  + '"predecessor":null}},"schema":1,"undone":[]}';

const repo = 'synthetic/private-papers';
const api = 'https://api.github.com/repos/' + repo;
const renamedLists = JSON.stringify({ schema: 1, lists: { 'list-a': renamed } });

function fixture(seed?: Record<string, string>) {
  const git = fixtureGit({
    [paperPath]: metadata, [statePath]: originalState, [listsPath]: renamedLists, ...seed,
  });
  const signal = new AbortController().signal;
  const reader = githubReader(git, repo, 'main', signal);

  async function advance(files: Record<string, string>) {
    const head = await reader.head();
    const parent: unknown = await (await git(api + '/git/commits/' + head)).json();
    ok(parent && typeof parent === 'object' && 'tree' in parent && parent.tree
      && typeof parent.tree === 'object' && 'sha' in parent.tree);
    const tree: unknown = await (await git(api + '/git/trees', { method: 'POST', body: JSON.stringify({
      base_tree: parent.tree.sha,
      tree: Object.entries(files).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })),
    }) })).json();
    ok(tree && typeof tree === 'object' && 'sha' in tree);
    const commit: unknown = await (await git(api + '/git/commits', { method: 'POST', body: JSON.stringify({
      tree: tree.sha, parents: [head], message: 'Competing edit',
    }) })).json();
    ok(commit && typeof commit === 'object' && 'sha' in commit);
    const response = await git(api + '/git/refs/heads/main', {
      method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: false }),
    });
    expect(response.ok).toBe(true);
    return reader.head();
  }

  return { git, reader, signal, advance };
}

test('a Daily save retries at fresh heads and commits only state and ledger', async () => {
  const { git, reader, signal, advance } = fixture({ [listsPath]: listText });
  const heads = [await reader.head()];
  let patches = 0;
  const send = vi.fn<GitHubRequest>(async (url, init) => {
    if (init?.method === 'PATCH' && ++patches <= 2) {
      heads.push(await advance({ [listsPath]: renamedLists }));
    }
    return git(url, init);
  });
  await saveDailyBundle(ledger, send, signal);
  expect(patches).toBe(3);
  const calls = send.mock.calls.map(([url, init]) => ({ url: new URL(url), init }));
  expect(calls.filter(({ url }) => url.pathname.includes('/contents/'))
    .map(({ url }) => [url.searchParams.get('ref'), url.pathname.split('/contents/')[1]]))
    .toEqual(heads.flatMap(head => [paperPath, statePath, ledgerPath, listsPath].map(path => [head, path])));
  const body = calls.filter(({ url }) => url.pathname.endsWith('/git/trees')).at(-1)?.init?.body;
  ok(typeof body === 'string');
  const tree: unknown = JSON.parse(body);
  expect(tree).toMatchObject({
    tree: [{ path: statePath, content: savedState }, { path: ledgerPath, content: savedLedger }],
  });
  const tip = await reader.head();
  expect((await reader.readAt(tip, statePath))?.text).toBe(savedState);
  expect((await reader.readAt(tip, ledgerPath))?.text).toBe(savedLedger);
  expect((await reader.readAt(tip, paperPath))?.text).toBe(metadata);
});

test('a Daily save stops after three conflicts', async () => {
  const { git, reader, signal } = fixture();
  const initial = await reader.head();
  const send = vi.fn<GitHubRequest>((url, init) => init?.method === 'PATCH'
    ? Promise.resolve(Response.json({ message: 'Conflict' }, { status: 409 })) : git(url, init));
  await expect(saveDailyBundle(ledger, send, signal)).rejects.toThrow('retry limit');
  expect(send.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(3);
  expect(await reader.head()).toBe(initial);
});

test('a Daily owner save rejects a layout that would write to worker metadata', async () => {
  const { git, reader, signal } = fixture({ [paperPath]: 'id,title,user_lists\r\npaper-a,Folding moons,A\r\n' });
  const initial = await reader.head();
  await expect(saveDailyBundle(ledger, git, signal)).rejects.toThrow('layout 5');
  expect(await reader.head()).toBe(initial);
});

test('a saved Undo retracts membership A by stable id and preserves a later addition to B', async () => {
  const { git, reader, signal } = fixture({
    [ledgerPath]: savedLedger,
    [statePath]: stateHeader + 'paper-a,,,A|B,,,,,,,,,\r\n',
  });
  await saveDailyBundle({ schema: 1, operations: {}, undone: [id] }, git, signal);
  const tip = await reader.head();
  expect((await reader.readAt(tip, statePath))?.text).toBe(originalState);
  expect((await reader.readAt(tip, ledgerPath))?.text).toBe(
    savedLedger.replace('"undone":[]', '"undone":["00000000-0000-0000-0000-000000000001"]'),
  );
});

test.each([
  ['both files match', savedState, savedLedger, true],
  ['paper state differs', savedState + '\n', savedLedger, false],
  ['the ledger differs', savedState, savedLedger + '\n', false],
] as const)('lost response checks both exact files when %s', async (_case, state, handled, confirmed) => {
  const { git, reader, signal, advance } = fixture();
  let patches = 0;
  const send = vi.fn<GitHubRequest>(async (url, init) => {
    if (init?.method !== 'PATCH') return git(url, init);
    if (++patches === 1) {
      await advance({ [statePath]: state, [ledgerPath]: handled });
      throw new TypeError('Lost response');
    }
    return Response.json({ message: 'Conflict' }, { status: 409 });
  });
  const save = saveDailyBundle(ledger, send, signal);
  if (confirmed) await expect(save).resolves.toBeUndefined();
  else await expect(save).rejects.toThrow('retry limit');
  const tip = await reader.head();
  const paths = send.mock.calls.map(([url]) => new URL(url)).filter(url =>
    url.searchParams.get('ref') === tip && url.pathname.includes('/contents/'));
  expect(paths.slice(0, 2).map(url => url.pathname.split('/contents/')[1]).sort()).toEqual([ledgerPath, statePath]);
  expect(patches).toBe(confirmed ? 1 : 3);
});
