import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readStorage, writeStorage } from '../../src/platform/storage';
import { fixtureGit } from '../../src/data/fixture-git';
import { type GitHubRequest } from '../../src/data/github';
import { openFixtureLibrary, openInspection } from '../../src/data/library';
import { type CapturedPaperEdit } from '../../src/data/paper-actions';
import { createPaperAutosave } from '../../src/data/paper-autosave';
import { writePinned } from '../../src/data/pinned-write';
import { isRecord } from '../../src/data/json';

const key = 'scholar_unpushed_v1';
const target = { repo: 'example-owner/fixture-library', branch: 'main' };
const metadata = 'id,title,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url\none,First paper,,,,,,\n';
const state = 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed\n';

let page: EventTarget & { visibilityState: DocumentVisibilityState };
let network: EventTarget;
let values: Map<string, string>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2001-02-03T00:00:00Z'));
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' } satisfies Pick<Document, 'visibilityState'>);
  network = new EventTarget();
  values = new Map();
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', network);
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => values.set(name, value),
    removeItem: (name: string) => values.delete(name),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function history() {
  return fixtureGit({ 'papers_database.csv': metadata, 'papers_state.csv': state });
}

function setup(git: GitHubRequest = history()) {
  const session = openFixtureLibrary(git);
  const autosave = createPaperAutosave(session, name => name);
  const edit: CapturedPaperEdit = {
    operationId: 'mark-read', paperId: 'one', baseline: { fields: { is_read: 'false' } },
    change: { fields: { is_read: 'true' } }, target, signal: session.signal,
  };
  return { autosave, edit, session };
}

test('saves five seconds after the last edit', async () => {
  const { autosave, edit } = setup();
  autosave.enqueue(edit);
  await vi.advanceTimersByTimeAsync(4000);
  autosave.enqueue({
    ...edit, operationId: 'pass', baseline: { fields: { is_passed: '' } }, change: { fields: { is_passed: 'true' } },
  });
  await vi.advanceTimersByTimeAsync(4999);
  expect(autosave.getState().status).toBe('pending');
  await vi.advanceTimersByTimeAsync(1);
  expect(autosave.getState().status).toBe('saving');
  await autosave.save();
  expect(autosave.getState()).toMatchObject({ status: 'saved', savedAt: Date.now() });
});

test('saves immediately when the tab hides', async () => {
  const { autosave, edit } = setup();
  autosave.enqueue(edit);
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  expect(autosave.getState().status).toBe('saving');
  await autosave.save();
  expect(readStorage('local', key)).toBeNull();
});

test('saves one second after reconnect', async () => {
  const { autosave, edit } = setup();
  autosave.enqueue(edit);
  network.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(999);
  expect(autosave.getState().status).toBe('pending');
  await vi.advanceTimersByTimeAsync(1);
  expect(autosave.getState().status).toBe('saving');
  await autosave.save();
  expect(autosave.getState().status).toBe('saved');
});

test.each([
  ['temporary failure', 503, {}, 30_000],
  ['server wait', 429, { 'Retry-After': '45' }, 45_000],
] as const)('keeps pending edits through a %s', async (_name, status, headers, delay) => {
  const git = history();
  let fail = true;
  const { autosave, edit } = setup((url, init) => fail
    ? Promise.resolve(new Response(null, { status, headers }))
    : git(url, init));
  autosave.enqueue(edit);
  await autosave.save();
  expect(autosave.getState().status).toBe('retry');
  expect(readStorage('local', key)).toBeTruthy();
  fail = false;
  await vi.advanceTimersByTimeAsync(delay - 1);
  expect(autosave.getState().status).toBe('retry');
  if (status === 429) {
    await autosave.retry();
    expect(autosave.getState().status).toBe('retry');
  }
  await vi.advanceTimersByTimeAsync(1);
  expect(autosave.getState().status).toBe('saving');
  await autosave.save();
  expect(autosave.getState().status).toBe('saved');
});

test('restores the pending list edit under the new signal and keeps the worker-added paper', async () => {
  const git = history();
  const first = setup(git);
  first.autosave.enqueue({
    ...first.edit, operationId: 'new-list', listId: 'new-list',
    baseline: { fields: { user_lists: '' } },
    change: {
      fields: { user_lists: 'Robots' },
      list: { name: 'Robots', names: ['Robots'], created: '2001-02-03', at: '2001-02-03', interest: null, deleted: false },
    },
  });
  await writePinned({
    target, signal: first.session.signal, message: 'Add fixture paper', maxAttempts: 1,
    checkOwnership() {}, acknowledge() {}, baseline: null, local: null,
    merge: () => Promise.resolve([
      { path: 'papers_database.csv', content: metadata + 'two,Second paper,,,,,,\n' },
      { path: 'papers_state.csv', content: state + 'two,true,,,,,,,,,,,\n' },
    ]),
    confirms: () => Promise.resolve(false),
  }, git);
  const { autosave, session } = setup(git);
  expect(first.session.signal.aborted).toBe(true);
  expect(autosave.getState()).toMatchObject({ status: 'pending', restored: true });
  await autosave.save();
  const head = await session.head();
  const savedState = (await session.readAt(head, 'papers_state.csv'))?.text;
  expect(savedState).toContain('Robots');
  expect(savedState).toContain('two,true');
  expect((await session.readAt(head, 'reading_lists.json'))?.text).toContain('"new-list"');
  expect((await session.readAt(head, 'papers_database.csv'))?.text).toContain('two,Second paper');
  expect(readStorage('local', key)).toBeNull();
});

test('switching to inspection cancels the scheduled retry of a restored edit and retains its backup', async () => {
  const git = history();
  const first = setup(git);
  first.autosave.enqueue(first.edit);
  const backup = values.get('sx-preview-' + key);
  expect(backup).toBeDefined();

  const send = vi.fn<GitHubRequest>(git).mockResolvedValueOnce(new Response(null, { status: 503 }));
  const restored = setup(send);
  expect(restored.autosave.getState()).toMatchObject({ status: 'pending', restored: true });
  await restored.autosave.save();
  expect(restored.autosave.getState().status).toBe('retry');
  expect(vi.getTimerCount()).toBe(1);

  const inspectionReads = vi.fn<GitHubRequest>(git);
  send.mockClear();
  const inspection = openInspection('synthetic-inspection-token', name => 'sx-preview-' + name, inspectionReads);
  await inspection.head();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(send).not.toHaveBeenCalled();
  expect(inspectionReads.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'GET']);
  expect(values.get('sx-preview-' + key)).toBe(backup);
});

test('stores only captured owner edit fields in preview storage', () => {
  const { autosave, edit } = setup();
  autosave.enqueue({ ...edit, change: { fields: { is_read: 'true', user_notes: 'Synthetic unrelated note' } } });
  expect([...values.keys()]).toEqual(['sx-preview-scholar_unpushed_v1']);
  const stored = JSON.stringify(readStorage('local', key));
  expect(stored).toContain('is_read');
  expect(stored).not.toMatch(/user_notes|Synthetic unrelated note|signal/);
});

test('ignores a backup for a different target and edits from another signal', async () => {
  const first = setup();
  first.autosave.enqueue(first.edit);
  const backup = readStorage('local', key);
  if (!isRecord(backup)) throw new Error('Missing pending fixture edit');
  writeStorage('local', key, { ...backup, target: { ...target, repo: 'synthetic/inspection' } });
  const { autosave } = setup();
  autosave.enqueue(first.edit);
  await vi.advanceTimersByTimeAsync(5000);
  expect(autosave.getState()).toMatchObject({ status: 'idle', restored: false });
});

test('requires confirmation before discarding the local backup', () => {
  const { autosave, edit } = setup();
  autosave.enqueue(edit);
  expect(autosave.discard(false)).toBe(false);
  expect(readStorage('local', key)).toBeTruthy();
  expect(autosave.discard(true)).toBe(true);
  expect(autosave.getState().status).toBe('discarded');
  expect(readStorage('local', key)).toBeNull();
});

test('acknowledging an earlier edit leaves the later edit queued and backed up', async () => {
  const git = history();
  const patch = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const { autosave, edit, session } = setup(async (url, init) => {
    if (init?.method === 'PATCH') {
      patch.resolve(undefined);
      await release.promise;
    }
    return git(url, init);
  });
  autosave.enqueue(edit);
  const saving = autosave.save();
  await Promise.race([patch.promise, saving]);
  expect(autosave.getState().status).toBe('saving');
  autosave.enqueue({
    ...edit, operationId: 'mark-unread', baseline: edit.change, change: { fields: { is_read: 'false' } },
  });
  release.resolve(undefined);
  await saving;
  expect(autosave.getState().status).toBe('pending');
  expect(JSON.stringify(readStorage('local', key))).not.toContain('mark-read');
  expect(JSON.stringify(readStorage('local', key))).toContain('mark-unread');
  expect((await session.readAt(await session.head(), 'papers_state.csv'))?.text).toContain('one,true');
  await autosave.save();
  expect((await session.readAt(await session.head(), 'papers_state.csv'))?.text).not.toContain('one,true');
  expect(readStorage('local', key)).toBeNull();
});
