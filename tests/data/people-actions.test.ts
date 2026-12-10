import { afterEach, expect, test, vi } from 'vitest';
import { fixtureGit } from '../../src/data/fixture-git';
import { readPeople } from '../../src/data/formats/directories';
import { type GitHubRequest } from '../../src/data/github';
import { openFixtureLibrary } from '../../src/data/library';
import { capturePeopleAction, capturePeopleUndo, writePeopleEdit, type CapturedPeopleEdit } from '../../src/data/people-actions';
import { writePinned } from '../../src/data/pinned-write';

const path = 'people_database.csv';
const target = { repo: 'example-owner/fixture-library', branch: 'main' };
const day = '2001-02-04';
const header = 'person_key,display_name,status,aliases,openalex_ids,date_updated,worker_column\n';
const alias = { kind: 'follow-typed', name: '  MÍRA   Z. EXAMPLE Jr. ', suggestions: [] } as const;
const suggestion = { key: 'mira-example', name: 'Mira Example', openalex: 'A1234', reason: 'Fixture topic' };

function setup(text?: string) {
  vi.setSystemTime(new Date(2001, 1, 4, 23, 30));
  const git = fixtureGit(text === undefined ? {} : { [path]: text });
  const race: { beforePublish?: () => Promise<void> } = {};
  const send: GitHubRequest = async (url, init) => {
    if (init?.method === 'PATCH' && race.beforePublish) {
      const compete = race.beforePublish;
      delete race.beforePublish;
      await compete();
    }
    return git(url, init);
  };
  const session = openFixtureLibrary(send);
  async function rows() {
    const file = await session.readAt(await session.head(), path);
    return readPeople(file?.bytes ?? null).rows;
  }
  async function worker(content: string) {
    await writePinned({
      target, signal: session.signal, message: 'Fixture worker update', maxAttempts: 1,
      checkOwnership() {}, acknowledge() {}, baseline: null, local: content,
      merge: (_read, _baseline, local) => Promise.resolve([{ path, content: local }]),
      confirms: () => Promise.resolve(false),
    }, git);
  }
  return { session, rows, worker, race };
}

type Action = Parameters<typeof capturePeopleAction>[2];
function capture(session: ReturnType<typeof openFixtureLibrary>, rows: ReturnType<typeof readPeople>['rows'], action: Action) {
  const operation = capturePeopleAction(session, rows, action);
  if (!operation || 'reason' in operation) throw new Error('Expected a captured People change');
  return operation;
}

afterEach(() => vi.useRealTimers());

test('people-follow-typed creates a missing directory with the folded key and the local date', async () => {
  const { session, rows } = setup();
  const edit = capture(session, await rows(), alias);
  await writePeopleEdit(session, edit);
  expect(await rows()).toMatchObject([{
    person_key: 'mira-example', display_name: 'MÍRA Z. EXAMPLE Jr.', status: 'confirmed', aliases: '',
    openalex_ids: '', discovered_from: 'manual: 2001-02-04 on the Interests page',
    date_added: day, date_updated: day, notes: '',
  }]);
});

test('people-follow-typed refuses an already followed folded alias', async () => {
  const { session, rows } = setup(header + 'mira-field,Mira Field,confirmed,Mira Example,A1234,2001-02-03,worker\n');
  expect(capturePeopleAction(session, await rows(), alias)).toEqual({ reason: 'already-following' });
});

test.each([
  { name: '  ', reason: 'empty' },
  { name: 'Mira', reason: 'invalid-name' },
])('people-follow-typed refuses a name with $reason', ({ name, reason }) => {
  const { session } = setup();
  expect(capturePeopleAction(session, [], { ...alias, name })).toEqual({ reason });
});

test('people-follow-suggestion keeps the suggested identification and offers Undo', async () => {
  const { session, rows } = setup();
  const edit = capture(session, await rows(), { kind: 'follow-suggestion', suggestion });
  const saved = await writePeopleEdit(session, edit);
  expect(await rows()).toMatchObject([{
    person_key: suggestion.key, status: 'confirmed', date_updated: day, openalex_ids: 'A1234',
    discovered_from: 'Who to follow: Fixture topic',
  }]);
  if (!saved) throw new Error('Expected a Follow receipt');
  await writePeopleEdit(session, capturePeopleUndo(saved));
  expect(await rows()).toEqual([]);
});

test('people-follow-typed uses the loaded suggestion for a matching name', async () => {
  const { session, rows } = setup();
  const edit = capture(session, await rows(), { ...alias, suggestions: [suggestion] });
  await writePeopleEdit(session, edit);
  expect(await rows()).toMatchObject([{ display_name: 'Mira Example', openalex_ids: 'A1234' }]);
});

test('people-dismiss-suggestion records a rejection without a Follow episode', async () => {
  const { session, rows } = setup();
  const saved = await writePeopleEdit(session, capture(session, await rows(), { kind: 'dismiss-suggestion', suggestion }));
  expect(await rows()).toMatchObject([{ person_key: suggestion.key, status: 'rejected', date_updated: day, episode: '' }]);
  if (!saved) throw new Error('Expected a Dismiss receipt');
  await writePeopleEdit(session, capturePeopleUndo(saved));
  expect(await rows()).toEqual([]);
});

test('people-unfollow preserves the episode and Undo restores only the status and date', async () => {
  const { session, rows } = setup(header.trimEnd() + ',episode\nmira-example,Mira Example,confirmed,,,2001-02-03,,1234567890abcdef\n');
  const saved = await writePeopleEdit(session, capture(session, await rows(), { kind: 'unfollow', key: suggestion.key }));
  expect(await rows()).toMatchObject([{ status: 'rejected', date_updated: day, episode: '1234567890abcdef' }]);
  if (!saved) throw new Error('Expected an Unfollow receipt');
  await writePeopleEdit(session, capturePeopleUndo(saved));
  expect(await rows()).toMatchObject([{ status: 'confirmed', date_updated: '2001-02-03', episode: '1234567890abcdef' }]);
});

test('people-refollow creates a new episode on the same day and stale Undo leaves it intact', async () => {
  const { session, rows } = setup(header + 'mira-example,Mira Example,rejected,,,2001-02-03,legacy\n');
  const first = await writePeopleEdit(session, capture(session, await rows(), { kind: 'follow-again', key: suggestion.key }));
  if (!first) throw new Error('Expected a Follow receipt');
  const [followed] = await rows();
  expect(followed).toMatchObject({ status: 'confirmed', date_updated: day });
  expect(followed?.episode).toMatch(/^[a-f0-9]{16}$/);
  await writePeopleEdit(session, capture(session, await rows(), { kind: 'unfollow', key: suggestion.key }));
  await writePeopleEdit(session, capture(session, await rows(), { kind: 'follow-again', key: suggestion.key }));
  const later = await rows();
  expect(later[0]).toMatchObject({ status: 'confirmed', date_updated: day, worker_column: 'legacy' });
  expect(later[0]?.episode).not.toBe(followed?.episode);
  const head = await session.head();
  await writePeopleEdit(session, capturePeopleUndo(first));
  expect(await session.head()).toBe(head);
  expect(await rows()).toEqual(later);
});

test('people-follow-episodes retains its date and episode while retrying a conflicting save', async () => {
  const { session, rows, worker, race } = setup();
  const edit = capture(session, await rows(), alias);
  if (!('change' in edit.edit) || edit.edit.change.status !== 'confirmed') throw new Error('Expected a Follow change');
  const first = { ...edit.edit.change };
  race.beforePublish = async () => {
    await worker(header + 'mira-field,Mira Field,rejected,Mira Example,A1234,2001-02-03,worker\n');
    vi.setSystemTime(new Date(2001, 1, 5, 0, 30));
  };
  const saved = await writePeopleEdit(session, edit);
  expect(first.date_updated).toBe(day);
  expect(saved?.undo).toEqual({
    key: 'mira-field', before: { status: 'rejected', date_updated: '2001-02-03', episode: '' }, written: first,
  });
  expect(await rows()).toMatchObject([{ person_key: 'mira-field', openalex_ids: 'A1234', worker_column: 'worker', ...first }]);
  if (!saved) throw new Error('Expected a receipt for the merged alias');
  await writePeopleEdit(session, capturePeopleUndo(saved));
  expect(await rows()).toMatchObject([{
    person_key: 'mira-field', status: 'rejected', date_updated: '2001-02-03', episode: '', openalex_ids: 'A1234', worker_column: 'worker',
  }]);
});

test.each(['worker-first', 'owner-first'])('people-follow-undo preserves identification and unknown columns in %s order', async order => {
  const initial = header + 'mira-field,Mira Field,rejected,Mira Example,,2001-02-03,\n';
  const { session, rows, worker } = setup(initial);
  const edit = capture(session, await rows(), alias);
  const enrich = async () => {
    const remote = await session.readAt(await session.head(), path);
    if (!remote?.text) throw new Error('Expected a fixture directory');
    await worker(remote.text.replace(/Mira Example,,(2001-02-0[34]),/, 'Mira Example,A1234,$1,worker'));
  };
  if (order === 'worker-first') await enrich();
  const saved = await writePeopleEdit(session, edit);
  if (order === 'owner-first') await enrich();
  expect(await rows()).toMatchObject([{
    person_key: 'mira-field', status: 'confirmed', date_updated: day, openalex_ids: 'A1234', worker_column: 'worker',
  }]);
  if (!saved) throw new Error('Expected an alias receipt');
  await writePeopleEdit(session, capturePeopleUndo(saved));
  expect(await rows()).toMatchObject([{
    person_key: 'mira-field', status: 'rejected', date_updated: '2001-02-03', episode: '', openalex_ids: 'A1234', worker_column: 'worker',
  }]);
});

test('people-follow-undo leaves a newly created row once the worker enriches it', async () => {
  const { session, rows, worker } = setup();
  const saved = await writePeopleEdit(session, capture(session, await rows(), alias));
  if (!saved) throw new Error('Expected a newly created row');
  const file = await session.readAt(await session.head(), path);
  if (!file?.text) throw new Error('Expected the saved CSV');
  const [columns, person] = file.text.trimEnd().split('\r\n');
  if (!columns || !person) throw new Error('Expected one saved person');
  await worker(columns + ',worker_column\n' + person + ',identified\n');
  const enriched = await rows();
  const head = await session.head();
  await writePeopleEdit(session, capturePeopleUndo(saved));
  expect(await session.head()).toBe(head);
  expect(await rows()).toEqual(enriched);
});

test('a malformed People file leaves the captured edit pending for retry', async () => {
  const { session, worker, rows } = setup('person_key,display_name,status\nmira-example,"unclosed');
  const edit = capture(session, readPeople(null).rows, alias);
  const pending = new Map([[edit.operationId, edit]]);
  async function flush(operation: CapturedPeopleEdit) {
    await writePeopleEdit(session, operation);
    pending.delete(operation.operationId);
  }
  const head = await session.head();
  await expect(flush(edit)).rejects.toThrow('unclosed quote');
  expect(await session.head()).toBe(head);
  expect(pending.get(edit.operationId)).toBe(edit);
  await worker(header);
  await flush(edit);
  expect(pending.size).toBe(0);
  expect(await rows()).toMatchObject([{ person_key: 'mira-example', status: 'confirmed', date_updated: day }]);
});

test('a captured People change cannot write in a replacement session', async () => {
  const { session } = setup();
  const edit = capture(session, [], alias);
  const next = setup();
  await expect(writePeopleEdit(next.session, edit)).rejects.toThrow('session');
  expect(await next.rows()).toEqual([]);
});
