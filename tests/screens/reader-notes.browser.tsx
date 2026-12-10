import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fixtureGit } from '../../src/data/fixture-git';
import { readNotesIndex, readPaperNotes } from '../../src/data/formats/notes';
import { type GitHubRequest } from '../../src/data/github';
import { isRecord } from '../../src/data/json';
import { openFixtureLibrary } from '../../src/data/library';
import { openReaderNotes } from '../../src/data/reader-notes';
import { writePinned } from '../../src/data/pinned-write';
import { createVault, decryptJson, encryptJson } from '../../src/data/vault';
import { databaseTransaction, openDatabase } from '../../src/platform/database';

const a = 'example-a';
const b = 'example-b';
const at = '2001-02-03T00:00:00.000Z';
const entry = { id: 'sample', text: 'First draft', created: at, updated: at };
const stroke = { id: 'stroke', page: 2, color: '#123', w: 0.01, pts: [[0.1, 0.2]], created: at, updated: at };
const indexName = '_index.json';
const paperName = a + '.json';
const paperPath = 'annotations/' + paperName;
const paperData = { v: 1, id: a, entries: [entry], annos: [], ink: [], deleted: {} };
const { key, metadata } = await createVault('fixture reader passphrase');
let db: IDBDatabase;
let generation: AbortController;

beforeEach(async () => {
  generation = new AbortController();
  db = await openDatabase('scholar_notes');
  await databaseTransaction(db, ['files'], 'readwrite', tx => tx.objectStore('files').clear());
});

afterEach(() => {
  generation.abort();
  vi.restoreAllMocks();
  db.close();
});

async function fixture(files: Record<string, object | string> = {}, intercept?: (
  send: GitHubRequest, url: string, init?: RequestInit
) => Promise<Response>) {
  const contents: Record<string, string> = { 'annotations/_vault.json': JSON.stringify(metadata) };
  for (const [name, value] of Object.entries(files)) {
    contents['annotations/' + name] = typeof value === 'string' ? value : JSON.stringify(await encryptJson(key, value));
  }
  const git = fixtureGit(contents);
  const session = openFixtureLibrary((url, init) => intercept ? intercept(git, url, init) : git(url, init));
  const vault = { key, meta: metadata, generation };
  return { notes: openReaderNotes(session, vault, a), session, vault, git };
}

async function storePaper(data: object, dirty: boolean) {
  const env = await encryptJson(key, data);
  await databaseTransaction(db, ['files'], 'readwrite', tx => tx.objectStore('files').put({
    env, dirty, base: dirty ? null : env.updated, sha: null,
  }, paperName));
}

async function local(name: string) {
  const row = await databaseTransaction(db, ['files'], 'readonly', tx => tx.objectStore('files').get(name));
  if (!isRecord(row)) throw new Error('Missing local fixture ciphertext');
  return { row, value: await decryptJson(key, row.env) };
}

async function compete(session: ReturnType<typeof openFixtureLibrary>, git: GitHubRequest, name: string, value: object) {
  const content = JSON.stringify(await encryptJson(key, value));
  await writePinned({
    target: { repo: 'example-owner/fixture-library', branch: 'main' }, signal: session.signal,
    message: 'Competing fixture edit', maxAttempts: 1, baseline: null, local: null,
    checkOwnership() {}, acknowledge() {},
    merge: () => Promise.resolve([{ path: 'annotations/' + name, content }]),
    confirms: () => Promise.resolve(false),
  }, git);
}

function pauseCrypto(method: 'encrypt' | 'decrypt') {
  const arrived = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const call = crypto.subtle[method].bind(crypto.subtle);
  vi.spyOn(crypto.subtle, method).mockImplementationOnce(async (...args) => {
    arrived.resolve(undefined);
    await release.promise;
    return call(...args);
  });
  return { arrived: arrived.promise, release: () => { release.resolve(undefined); } };
}

const add = { collection: 'entries', itemId: entry.id, baseline: null, fields: { text: entry.text } } as const;
const edit = { ...add, baseline: entry, fields: { text: 'Edited draft' } };
const remove = { ...edit, fields: null };

test('confirmed absence can be edited', async () => {
  const { notes } = await fixture();
  expect(await notes.read()).toEqual({ ...paperData, entries: [] });
  const result = await notes.edit(add);
  expect(result.local).toBe('saved');
  expect(await result.sync).toBe('synced');
  const { value } = await local(paperName);
  const [saved] = readPaperNotes(paperName, value).entries;
  expect(saved).toMatchObject({ id: entry.id, text: entry.text });
  expect(saved?.created).toBeTypeOf('string');
  expect(saved?.updated).toBe(saved?.created);
  expect(readNotesIndex((await local(indexName)).value).papers[a]).toMatchObject({ h: 0, c: 0, g: 1, d: 0 });
});

test('a failed first read does not create an editable paper', async () => {
  const { notes } = await fixture({}, (git, url, init) => {
    if (url.includes('/contents/' + paperPath)) throw new TypeError('Offline fixture');
    return git(url, init);
  });
  await expect(notes.read()).rejects.toThrow('Offline fixture');
  await expect(notes.edit(add)).rejects.toThrow('Offline fixture');
  await expect(local(paperName)).rejects.toThrow('Missing local fixture ciphertext');
});

test('reads dirty local ciphertext in preference to a clean remote copy', async () => {
  const { notes } = await fixture({ [paperName]: paperData });
  const dirty = { ...entry, text: 'Pending local text' };
  await storePaper({ ...paperData, entries: [dirty] }, true);
  expect((await notes.read()).entries).toEqual([dirty]);
});

test('a legacy note without notesUpdated keeps its item ID across reads and edits', async () => {
  const { notes } = await fixture({ [paperName]: { ...paperData, entries: [], notes: entry.text } });
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date(at));
    const [baseline] = (await notes.read()).entries;
    if (!baseline) throw new Error('Missing legacy fixture note');
    vi.setSystemTime(new Date('2001-02-04T00:00:00.000Z'));
    const saved = await notes.edit({ ...edit, itemId: baseline.id, baseline });
    expect(saved.local).toBe('saved');
    await saved.sync;
    expect((await notes.read()).entries).toMatchObject([{ id: baseline.id, text: 'Edited draft' }]);
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  ['ciphertext', '{"v":1,"iv":"invalid","ct":"invalid","updated":"2001-02-03T00:00:00.000Z"}', 'Invalid vault envelope'],
  ['paper shape', { ...paperData, id: b }, 'Invalid decrypted paper notes'],
])('rejects malformed %s on the first read', async (_kind, value, message) => {
  const { notes } = await fixture({ [paperName]: value });
  await expect(notes.read()).rejects.toThrow(message);
});

test.each(['new local save', 'vault lock'])('a decrypt in flight respects %s', async race => {
  const { notes } = await fixture({ [paperName]: paperData });
  const pause = pauseCrypto('decrypt');
  const reading = notes.read();
  await pause.arrived;
  const later = { ...entry, text: 'New local text' };
  if (race === 'vault lock') generation.abort(new Error('Fixture vault locked'));
  else await storePaper({ ...paperData, entries: [later] }, true);
  pause.release();

  if (race === 'vault lock') {
    await expect(reading).rejects.toThrow('Fixture vault locked');
    await expect(local(paperName)).rejects.toThrow('Missing local fixture ciphertext');
  } else {
    expect((await reading).entries).toEqual([later]);
    expect((await local(paperName)).row.dirty).toBe(true);
  }
});

test('simultaneous local edits survive encryption while sync remains pending', async () => {
  const { notes } = await fixture({ [paperName]: paperData }, (git, url, init) =>
    init?.method === 'PATCH' ? Promise.resolve(new Response(null, { status: 500 })) : git(url, init));
  await notes.read();
  const pause = pauseCrypto('encrypt');
  const first = notes.edit({ ...add, itemId: 'another', fields: { text: 'Independent note' } });
  await pause.arrived;
  const second = await notes.edit(edit);
  pause.release();
  const saved = await first;

  expect(saved.local).toBe('saved');
  expect(await saved.sync).toBe('pending');
  expect(await second.sync).toBe('pending');
  const { row, value } = await local(paperName);
  expect(row.dirty).toBe(true);
  expect(JSON.stringify(row)).not.toContain('Independent note');
  const [updated, independent] = readPaperNotes(paperName, value).entries;
  expect(updated).toMatchObject({ id: entry.id, text: 'Edited draft', created: at });
  expect(updated?.updated && updated.updated > at).toBe(true);
  expect(independent).toMatchObject({ id: 'another', text: 'Independent note' });
  expect(readNotesIndex((await local(indexName)).value).papers[a]).toMatchObject({ g: 2, d: 0 });
});

test('delete writes a tombstone, and Undo from B restores only the deleted note on A', async () => {
  const { notes, session, vault } = await fixture({ [paperName]: paperData });
  const saved = await notes.edit(remove);
  await saved.sync;
  const deleted = readPaperNotes(paperName, (await local(paperName)).value);
  expect(deleted.entries).toEqual([]);
  expect(deleted.deleted.sample && deleted.deleted.sample > at).toBe(true);
  expect(readNotesIndex((await local(indexName)).value).papers[a]).toMatchObject({ g: 0 });
  const other = openReaderNotes(session, vault, b);
  const unrelated = await notes.edit({ ...add, itemId: 'other' });
  await unrelated.sync;
  const undone = await other.undo(saved.operationId);
  expect(undone.local).toBe('saved');
  await undone.sync;

  const restored = await notes.read();
  expect(restored.entries).toMatchObject([{ id: entry.id, text: entry.text, created: at }, { id: 'other' }]);
  expect(restored.entries[0]?.updated && restored.entries[0].updated > (deleted.deleted.sample ?? '')).toBe(true);
  expect(readNotesIndex((await local(indexName)).value).papers[a]).toMatchObject({ g: 2 });
  expect((await other.read()).entries).toEqual([]);
});

test('Undo of a note edit yields to a newer edit during encryption', async () => {
  const { notes } = await fixture({ [paperName]: paperData });
  const saved = await notes.edit(edit);
  await saved.sync;
  const [before] = (await notes.read()).entries;
  if (!before) throw new Error('Missing edited fixture note');
  const pause = pauseCrypto('encrypt');
  const undo = notes.undo(saved.operationId);
  await pause.arrived;
  const newer = await notes.edit({ ...edit, baseline: before, fields: { text: 'Latest draft' } });
  await newer.sync;
  pause.release();

  expect((await undo).local).toBe('unchanged');
  expect((await notes.read()).entries).toMatchObject([{ text: 'Latest draft' }]);
});

test('Undo removes an optional field introduced by a note edit', async () => {
  const { notes } = await fixture({ [paperName]: paperData });
  const saved = await notes.edit({ ...edit, fields: {
    hand: { h: 0.2, strokes: [{ id: 'sample-stroke', color: '#123', w: 0.01, pts: [[0.1, 0.2]] }] },
  } });
  await saved.sync;
  const undone = await notes.undo(saved.operationId);
  await undone.sync;
  const [restored] = (await notes.read()).entries;
  expect(restored).toEqual({ ...entry, updated: restored?.updated });
});

test('removing ink preserves upload metadata and publishes zero ink with a tombstone', async () => {
  const uploadBrief = { at, title: 'Synthetic upload' };
  const index = { v: 1, papers: { [a]: { d: 1, extension: 'keep' } } };
  const { notes } = await fixture({ [paperName]: { ...paperData, uploadBrief, ink: [stroke] }, [indexName]: index });
  const [baseline] = (await notes.read()).ink;
  if (!baseline) throw new Error('Missing fixture stroke');
  const saved = await notes.edit({ collection: 'ink', itemId: stroke.id, baseline, fields: null });
  await saved.sync;
  const removed = readPaperNotes(paperName, (await local(paperName)).value);
  expect(removed).toMatchObject({ ink: [], uploadBrief });
  expect(removed.deleted.stroke && removed.deleted.stroke > at).toBe(true);
  expect(readNotesIndex((await local(indexName)).value).papers[a]).toMatchObject({ g: 1, d: 0, extension: 'keep' });
});

test('renaming one color preserves other labels, reading, and uploads', async () => {
  const index = { v: 1, papers: { [a]: { g: 1 } }, colors: { red: 'Old label', blue: 'Read' }, colorsUpdated: at,
    reading: { [b]: { pos: 2.4, at } }, uploads: { [a]: { title: 'Synthetic upload' } } };
  const { notes } = await fixture({ [indexName]: index });
  const saved = await notes.updateIndex({ colors: { red: 'New label' } });
  await saved.sync;
  const updated = readNotesIndex((await local(indexName)).value);
  expect(updated).toMatchObject({ ...index, colors: { red: 'New label', blue: 'Read' }, colorsUpdated: updated.colorsUpdated });
  expect(updated.colorsUpdated && updated.colorsUpdated > at).toBe(true);
});

test('an encrypted reading update keeps newer positions and unrelated index fields', async () => {
  const index = { v: 1, papers: { [a]: { g: 1 } }, colors: { red: 'Check' },
    reading: { [a]: { pos: 3, at: '2001-02-04T00:00:00.000Z' } }, extra: 'fixture metadata' };
  const { notes } = await fixture({ [indexName]: index });
  const saved = await notes.updateIndex({ reading: { [a]: { pos: 2, at }, [b]: { pos: 2.4, at } } });
  await saved.sync;
  expect((await local(indexName)).value).toEqual({
    ...index, reading: { ...index.reading, [b]: { pos: 2.4, at } },
  });
});

test('Undo removes a custom color label and keeps a later rename of another label', async () => {
  const { notes } = await fixture();
  const renamed = await notes.updateIndex({ colors: { red: 'New label' } });
  await renamed.sync;
  const other = await notes.updateIndex({ colors: { blue: 'Read' } });
  await other.sync;
  const result = await notes.undo(renamed.operationId);
  await result.sync;
  expect(readNotesIndex((await local(indexName)).value).colors).toEqual({ blue: 'Read' });
});

test('a failed local commit can retry the same item ID', async () => {
  const { notes } = await fixture();
  const failed = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, name) {
    const request = this.add(value, name);
    if (name === indexName) this.transaction.abort();
    return request;
  });
  await expect(notes.edit(add)).rejects.toThrow();
  failed.mockRestore();
  await expect(local(paperName)).rejects.toThrow('Missing local fixture ciphertext');
  await expect(local(indexName)).rejects.toThrow('Missing local fixture ciphertext');

  const retry = await notes.edit(add);
  await retry.sync;
  expect(readPaperNotes(paperName, (await local(paperName)).value).entries).toMatchObject([{ id: entry.id }]);
});

test('an oversized encrypted edit leaves both local records untouched', async () => {
  const { notes } = await fixture();
  await expect(notes.edit({ ...add, fields: { text: 'x'.repeat(3 * 1024 * 1024) } })).rejects.toThrow('size limit');
  await expect(local(paperName)).rejects.toThrow('Missing local fixture ciphertext');
  await expect(local(indexName)).rejects.toThrow('Missing local fixture ciphertext');
});

test('Undo can publish deletion of a note near the encrypted size limit', async () => {
  const { notes } = await fixture();
  const saved = await notes.edit({ ...add, fields: { text: '\\'.repeat(1300 * 1024) } });
  expect(await saved.sync).toBe('synced');
  const undone = await notes.undo(saved.operationId);
  expect(await undone.sync).toBe('synced');
  expect((await notes.read()).entries).toEqual([]);
});

test('Undo preserves a newer remote edit when the pinned save retries', async () => {
  let advance: (() => Promise<void>) | undefined;
  const { notes, session, git } = await fixture({ [paperName]: paperData }, async (send, url, init) => {
    if (init?.method === 'PATCH' && advance) {
      const change = advance;
      advance = undefined;
      await change();
    }
    return send(url, init);
  });
  const saved = await notes.edit(edit);
  await saved.sync;
  const [previous] = (await notes.read()).entries;
  if (!previous?.updated) throw new Error('Missing fixture edit clock');
  const updated = new Date(Date.parse(previous.updated) + 1).toISOString();
  const remote = { ...previous, updated, text: 'Other device' };
  advance = () => compete(session, git, paperName, { ...paperData, entries: [remote] });

  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(updated) + 1000);
  const undone = await notes.undo(saved.operationId);
  expect(await undone.sync).toBe('synced');
  expect(readPaperNotes(paperName, (await local(paperName)).value).entries).toEqual([remote]);
});

test.each([
  ['same color', 'Other device', 'Other device'],
  ['different color', 'Renamed', 'Original'],
])('color Undo preserves a competing edit to the %s during pinned retry', async (_kind, label, expected) => {
  let advance: (() => Promise<void>) | undefined;
  const index = { v: 1, papers: {}, colors: { red: 'Original' }, colorsUpdated: at };
  const { notes, session, git } = await fixture({ [indexName]: index }, async (send, url, init) => {
    if (init?.method === 'PATCH' && advance) {
      const change = advance;
      advance = undefined;
      await change();
    }
    return send(url, init);
  });
  const renamed = await notes.updateIndex({ colors: { red: 'Renamed' } });
  await renamed.sync;
  const current = readNotesIndex((await local(indexName)).value);
  const clock = new Date(Date.parse(current.colorsUpdated ?? '') + 1).toISOString();
  advance = () => compete(session, git, indexName, {
    ...current, colors: { red: label, blue: 'Keep' }, colorsUpdated: clock,
  });

  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(clock) + 1000);
  const result = await notes.undo(renamed.operationId);
  expect(await result.sync).toBe('synced');
  expect(readNotesIndex((await local(indexName)).value).colors).toEqual({ red: expected, blue: 'Keep' });
});
