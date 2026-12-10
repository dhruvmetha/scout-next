import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRequestReadOptions, addRequests } from '../../src/data/add-request';
import { fixtureGit } from '../../src/data/fixture-git';
import { githubReader, type GitHubRequest } from '../../src/data/github';
import { isRecord } from '../../src/data/json';
import { openFixtureLibrary } from '../../src/data/library';
import { readStorage, writeStorage } from '../../src/platform/storage';

const target = { repo: 'example-owner/fixture-library', branch: 'main' };
const binding = `${target.repo}@${target.branch}`;
const base = `https://api.github.com/repos/${target.repo}`;
const ref = '/git/refs/heads/main';
const key = 'scholar_requests_v1';
const id = 'ab'.repeat(16);
const at = '2001-02-03T00:00:00Z';
const input = 'A fixture paper';
const path = `requests/${id}.json`;
const stopPath = `requests/${id}.stop.json`;
const statusPath = `requests/${id}.status.json`;
const body = `{"schema":1,"id":"${id}","kind":"add","input":"${input}","star":false,"at":"${at}"}`;
const stopBody = `{"schema":1,"id":"${id}","at":"${at}"}`;
const destination = { list: 'Moons', listId: 'list-fixture' };
const legacyRow = {
  id, kind: 'add', paper: null, at, input, star: false, fromSimilar: false, sent: false,
  stop: false, stopAt: null, stopSent: false, ended: null, destination: null,
};

let page: EventTarget & { visibilityState: string };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(at));
  vi.spyOn(crypto, 'getRandomValues').mockReturnValueOnce(Uint8Array.from({ length: 16 }, () => 0xab));
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', page);
  vi.stubGlobal('fetch', () => { throw new Error('Unexpected network request'); });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function history(files: Record<string, string | Uint8Array> = {}) {
  const git: GitHubRequest = fixtureGit(files);
  const reader = githubReader(git, target.repo, target.branch, new AbortController().signal);
  async function gitJson(route: string, body?: object) {
    const response = await git(base + route, body && { method: 'POST', body: JSON.stringify(body) });
    const doc: unknown = await response.json();
    if (!response.ok || !isRecord(doc) || typeof doc.sha !== 'string') throw new Error('Invalid fake Git reply');
    return { sha: doc.sha, tree: doc.tree };
  }
  async function worker(files: Record<string, string | null>) {
    const parent = await reader.head();
    const commit = await gitJson('/git/commits/' + parent);
    if (!isRecord(commit.tree)) throw new Error('Missing worker base tree');
    const tree = await gitJson('/git/trees', {
      base_tree: commit.tree.sha,
      tree: Object.entries(files).map(([path, content]) => ({
        path, type: 'blob', mode: '100644', ...(content === null ? { sha: null } : { content }),
      })),
    });
    const next = await gitJson('/git/commits', { tree: tree.sha, parents: [parent], message: 'Fake worker' });
    expect((await git(base + ref, { method: 'PATCH', body: JSON.stringify({ sha: next.sha, force: false }) })).ok).toBe(true);
  }
  const read = async (path: string) => {
    const file = await reader.readAt(await reader.head(), path, addRequestReadOptions(path, id));
    if (file) return new TextDecoder().decode(file.bytes);
  };
  return { git, reader, worker, read };
}

function open(request: GitHubRequest) {
  const owner = new AbortController();
  const send = vi.fn(request);
  return { owner, send, ...addRequests({ target, request: send, signal: owner.signal }) };
}

function status(state: string, fields: object = {}) {
  return JSON.stringify({ schema: 1, id, kind: 'add', state, reason: '', at, next_at: null, ...fields });
}

test.each(['https://example.invalid/paper', '10.1234/fixture', '9901.01234v2', input])(
  'lists-add-start accepts %s with star disabled', async input => {
    const { git, read } = history();
    const requests = open(git);
    expect(requests.start(input)).toBe(id);
    await requests.retry(id);
    expect(await read(path)).toBe(`{"schema":1,"id":"${id}","kind":"add","input":"${input}","star":false,"at":"${at}"}`);
  },
);

test('clips Add input at a UTF-8 character boundary', async () => {
  const { git, read } = history();
  const requests = open(git);
  const clipped = 'a' + '😀'.repeat(499);
  requests.start(' \n' + clipped + '😀 ');
  await requests.retry(id);
  expect(await read(path)).toBe(body.replace(input, clipped));
});

test('two rapid global submits share the active request', async () => {
  const { git } = history();
  const requests = open(git);
  expect(requests.start(input)).toBe(id);
  expect(requests.start('Another fixture title')).toBe(id);
  await requests.retry(id);
  expect(requests.items()).toMatchObject([{ id, input, sent: true }]);
  expect(requests.send.mock.calls.filter(([url]) => url === base + ref)).toHaveLength(1);
});

test.each([undefined, destination])('Add forms share the first request and its destination %j', async first => {
  const requests = open(history().git);
  requests.start(input, first);
  expect(requests.start('Another title', first ? undefined : destination)).toBe(id);
  await requests.retry(id);
  expect(requests.items()).toMatchObject([{ id, destination: first ? { ...first, job: id, input } : null }]);
});

test('a lost create success is acknowledged without a second commit', async () => {
  const { git, read } = history();
  const requests = open(async (url, init) => {
    const response = await git(url, init);
    if (url === base + ref) throw new Error('Response lost');
    return response;
  });
  requests.start(input);
  await requests.retry(id);
  expect(requests.items()).toMatchObject([{ id, sent: true }]);
  expect(await read(path)).toBe(body);
  expect(requests.send.mock.calls.filter(([url]) => url === base + ref)).toHaveLength(1);
});

test.each([
  ['different JSON bytes', new TextEncoder().encode(body.replace(`"schema":1,"id":"${id}"`, `"id":"${id}","schema":1`))],
  ['non-UTF-8 bytes', new Uint8Array(body.length).fill(0xff)],
])('a conflicting create preserves %s', async (_label, foreign) => {
  const { git, reader } = history({ [path]: foreign });
  const requests = open(git);
  requests.start(input);
  await requests.retry(id);
  expect(requests.items()).toMatchObject([{ id, sent: false, status: { state: 'failed', reason: 'unsaved' } }]);
  expect(await reader.readAt(await reader.head(), path, addRequestReadOptions(path, id))).toMatchObject({ bytes: foreign });
  expect(requests.send.mock.calls.some(([url]) => url === base + ref)).toBe(false);
});

test('session replacement preserves offline Add and Stop bytes for the same owner', async () => {
  const { git, read } = history();
  const old = openFixtureLibrary(() => Promise.reject(new Error('Offline')));
  const offline = addRequests({ target, request: old.request, signal: old.signal });
  offline.start(input, destination);
  await offline.stop(id);
  expect(offline.items()).toMatchObject([{ id, unsent: true }]);
  vi.setSystemTime(new Date('2001-02-03T00:01:00Z'));
  const send = vi.fn(git);
  const replacement = openFixtureLibrary(send);
  const reopened = addRequests({ target, request: replacement.request, signal: replacement.signal });
  expect(offline.items()).toEqual([]);
  expect(reopened.items()).toMatchObject([{ id, destination: { ...destination, job: id, input } }]);
  expect(send).not.toHaveBeenCalled();
  await reopened.retry(id);
  expect(await read(path)).toBe(body);
  expect(await read(stopPath)).toBe(stopBody);
});

test('a queue bound to one fixture repository cannot load under another', async () => {
  const requests = open(() => Promise.reject(new Error('Offline')));
  requests.start(input);
  await requests.retry(id);
  requests.owner.abort();
  const request = vi.fn<GitHubRequest>();
  expect(() => addRequests({
    target: { repo: 'synthetic/private-papers', branch: 'main' },
    request, signal: new AbortController().signal,
  })).toThrow('request queue is bound');
  expect(request).not.toHaveBeenCalled();
  expect(readStorage('local', key)).toMatchObject({ target: binding, items: [{ id, body }] });
});

test('an unbound legacy queue cannot be adopted by a fixture owner', () => {
  writeStorage('local', key, { v: 1, items: [{ ...legacyRow, status: null }] });
  const request = vi.fn<GitHubRequest>();
  expect(() => open(request)).toThrow('request queue is bound');
  expect(request).not.toHaveBeenCalled();
  expect(readStorage('local', key)).toMatchObject({ items: [{ id }] });
});

test('verified oversize Add metadata ends the request without reading the blob', async () => {
  const requests = open(history({ [path]: new Uint8Array(8193) }).git);
  requests.start(input);
  await requests.retry(id);
  expect(requests.items()).toMatchObject([{ id, status: { state: 'failed', reason: 'unsaved' } }]);
  expect(requests.send.mock.calls.some(([url]) => url.includes('/git/blobs/') || url === base + ref)).toBe(false);
  requests.send.mockClear();
  await vi.advanceTimersByTimeAsync(15000);
  expect(requests.send).not.toHaveBeenCalled();
});

test('Stop queued during the first send writes exactly the two page-owned paths', async () => {
  const { git, read } = history();
  const paused = Promise.withResolvers<undefined>();
  const reached = Promise.withResolvers<undefined>();
  let creating = true;
  const requests = open(async (url, init) => {
    if (url === base + ref && creating) {
      creating = false;
      reached.resolve(undefined);
      await paused.promise;
    }
    return git(url, init);
  });
  requests.start(input);
  await reached.promise;
  expect(readStorage('local', key)).toMatchObject({ items: [{ id, at, body, sent: false }] });
  const stopped = requests.stop(id);
  expect(readStorage('local', key)).toMatchObject({ items: [{ id, stopAt: at, stopBody, stopSent: false }] });
  paused.resolve(undefined);
  await stopped;
  expect(await read(path)).toBe(body);
  expect(await read(stopPath)).toBe(stopBody);
  expect(requests.send.mock.calls.filter(([url]) => url === base + '/git/trees')
    .map(([, init]): unknown => typeof init?.body === 'string' ? JSON.parse(init.body) : null)).toMatchObject([
    { tree: [{ path }] }, { tree: [{ path: stopPath }] },
  ]);
});

test.each(['done', 'stopped', 'failed'])('lists-add-status follows worker progress through %s', async terminal => {
  const { git, worker } = history();
  const requests = open(git);
  requests.start(input);
  await requests.retry(id);
  for (const state of ['waiting', 'working', 'retrying', terminal]) {
    const result = state === 'done' ? { added: [{ id: 'fixture-paper', title: 'Another paper' }], existing: ['other-paper'] } : {};
    await worker({ [statusPath]: status(state, result) });
    await requests.refresh();
    expect(requests.items()).toMatchObject([{ id, status: { state, ...result } }]);
  }
  const reopened = open(git);
  expect(reopened.items()).toMatchObject([{ id, status: { state: terminal } }]);
  expect(JSON.stringify(readStorage('local', key))).not.toContain('Another paper');
  const fresh = reopened.start(input);
  expect(fresh).not.toBe(id);
  await reopened.retry(fresh);
});

test.each([
  ['an older Add ID', status('done', { id: 'cd'.repeat(16) })],
  ['the wrong kind', status('done', { kind: 'brief' })],
  ['malformed bytes', '{'],
  ['an oversized status', status('done', { reason: 'x'.repeat(8192) })],
])('ignores %s at the tracked status path', async (_name, wrong) => {
  const { git, worker } = history();
  const requests = open(git);
  requests.start(input);
  await requests.retry(id);
  await worker({ [statusPath]: status('working') });
  await requests.refresh();
  await worker({ [statusPath]: wrong });
  await requests.refresh();
  expect(requests.items()).toMatchObject([{ id, status: { state: 'working' } }]);
});

test('a status with the right size and wrong SHA cannot end a request', async () => {
  const { git, worker } = history();
  const requests = open(async (url, init) => url.includes('/git/blobs/')
    ? new Response(status('stopped')) : git(url, init));
  requests.start(input);
  await requests.retry(id);
  await worker({ [statusPath]: status('working') });
  await requests.refresh();
  expect(requests.items()).toMatchObject([{ id, status: null }]);
});

test.each([status('working'), status('working', { schema: 2 })])(
  'an unchanged verified status SHA does not download or announce %s again', async bytes => {
    const { git, worker } = history();
    const send = vi.fn(git);
    const announce = vi.fn();
    const requests = addRequests({ target, request: send, signal: new AbortController().signal }, announce);
    requests.start(input);
    await requests.retry(id);
    await worker({ [statusPath]: status('working') });
    await requests.refresh();
    await worker({ [statusPath]: bytes });
    await requests.refresh();
    send.mockClear();
    announce.mockClear();
    await worker({ 'activity.json': '{}' });
    await requests.refresh();
    expect(announce).not.toHaveBeenCalled();
    expect(send.mock.calls.some(([url]) => url.includes('/git/blobs/'))).toBe(false);
    expect(requests.items()).toMatchObject([{ id, status: { state: 'working' } }]);
  },
);

test('retires a request only after the worker files are gone', async () => {
  const { git, worker } = history();
  const requests = open(git);
  requests.start(input);
  await requests.retry(id);
  await worker({ [statusPath]: status('waiting') });
  await requests.refresh();
  await worker({ [statusPath]: null });
  await requests.refresh();
  expect(requests.items()).toMatchObject([{ id, gone: false }]);
  await worker({ [path]: null });
  await requests.refresh();
  expect(requests.items()).toMatchObject([{ id, gone: true }]);
});

test('polls at the classic cadence while visible and resumes after 500 ms', async () => {
  const { git } = history();
  const requests = open(git);
  await vi.advanceTimersByTimeAsync(15000);
  expect(requests.send).not.toHaveBeenCalled();
  requests.start(input);
  await requests.retry(id);
  requests.send.mockClear();
  await vi.advanceTimersByTimeAsync(14999);
  expect(requests.send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(requests.send).toHaveBeenCalled();
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  await requests.refresh();
  requests.send.mockClear();
  await vi.advanceTimersByTimeAsync(15000);
  expect(requests.send).not.toHaveBeenCalled();
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(499);
  expect(requests.send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(requests.send).toHaveBeenCalled();
  await requests.refresh();
});

test('locking cancels polling, ignores an in-flight reply and erases the queue', async () => {
  const transaction = { oncomplete() {}, objectStore: () => ({ delete() {} }) };
  const request = {
    onsuccess() {},
    result: { close() {}, transaction() {
      queueMicrotask(() => { transaction.oncomplete(); });
      return transaction;
    } },
  };
  vi.stubGlobal('indexedDB', { open() {
    queueMicrotask(() => { request.onsuccess(); });
    return request;
  } });
  const { git, worker } = history();
  const reading = Promise.withResolvers<undefined>();
  const reply = Promise.withResolvers<undefined>();
  const send = vi.fn<GitHubRequest>(async (url, init) => {
    if (url.includes('/contents/' + statusPath)) {
      reading.resolve(undefined);
      await reply.promise;
    }
    return git(url, init);
  });
  const library = openFixtureLibrary(send);
  const requests = addRequests({ target, request: library.request, signal: library.signal });
  requests.start(input);
  await requests.retry(id);
  await worker({ [statusPath]: status('done') });
  const refresh = requests.refresh();
  await reading.promise;
  await library.lock();
  reply.resolve(undefined);
  await refresh;
  expect(requests.items()).toEqual([]);
  expect(readStorage('local', key)).toBeNull();
  send.mockClear();
  await vi.advanceTimersByTimeAsync(15000);
  expect(send).not.toHaveBeenCalled();
});

test('fixture path reads reject bad paths and stay denied in inspection', async () => {
  const send = vi.fn(fixtureGit({ [path]: body }));
  const signal = new AbortController().signal;
  const reader = githubReader(send, target.repo, target.branch, signal);
  const inspection = githubReader(send, target.repo, target.branch, signal, 'fixture-inspection');
  const head = await reader.head();
  send.mockClear();
  for (const denied of ['requests', 'requests/not-an-id.json', `requests/${id}.other.json`, `requests/${id}.json\n`]) {
    expect(() => addRequestReadOptions(denied, id)).toThrow();
  }
  for (const denied of [path, stopPath, statusPath]) {
    await expect(inspection.readAt(head, denied, addRequestReadOptions(denied, id))).rejects.toThrow();
    await expect(reader.readAt(head, denied)).rejects.toThrow();
    expect(() => addRequestReadOptions(denied, 'aa'.repeat(16))).toThrow();
  }
  expect(send).not.toHaveBeenCalled();
  expect(await reader.readAt(head, path, addRequestReadOptions(path, id))).toMatchObject({ bytes: new TextEncoder().encode(body) });
});

test('refuses a non-fixture owner before loading or following requests', () => {
  const request = vi.fn<GitHubRequest>();
  expect(() => addRequests({
    target: { repo: 'example-owner/nonfixture-library', branch: 'main' },
    request, signal: new AbortController().signal,
  })).toThrow('fixture owner');
  expect(request).not.toHaveBeenCalled();
});

test('recovers a legacy unsent row without status or bytes beside a malformed row', async () => {
  const { git, read } = history();
  writeStorage('local', 'scholar_target_v1', binding);
  writeStorage('local', key, { v: 1, items: [null, { ...legacyRow, stop: true, stopAt: at }] });
  const requests = open(git);
  await requests.retry(id);
  expect(await read(path)).toBe(body);
  expect(await read(stopPath)).toBe(stopBody);
});

test('quietly recovers the worker result for an older ended record with no status', async () => {
  const { git } = history({ [statusPath]: status('done', { existing: ['fixture-paper'] }) });
  writeStorage('local', key, { v: 1, target: binding, items: [{
    ...legacyRow, ended: Date.now(), status: null,
  }] });
  const requests = open(git);
  expect(requests.items()).toMatchObject([{ id, gone: false }]);
  await requests.refresh();
  expect(requests.items()).toMatchObject([{ id, gone: false, quiet: true, status: { state: 'done', existing: ['fixture-paper'] } }]);
  expect(requests.send.mock.calls.some(([url]) => url === base + ref)).toBe(false);
});

test.each([
  [{ list: 'Renamed', ids: ['fixture-paper'], waiting: false, listId: 'another-list' }, { list: 'Renamed', listId: destination.listId,
    job: id, input, ids: ['fixture-paper'], waiting: false }],
  [null, null],
] as const)('persists destination change %j across a session reopen', async (change, expected) => {
  const { git } = history();
  const requests = open(git);
  requests.start(input, destination);
  await requests.retry(id);
  requests.updateDestination(id, change);
  const reopened = open(git);
  expect(reopened.items()).toMatchObject([{ id, destination: expected }]);
});

test('keeps classic’s recent request limit and preserves older destinations', async () => {
  const { git } = history();
  const items = Array.from({ length: 21 }, (_, i) => {
    const job = i.toString(16).padStart(32, '0');
    return {
      id: job, kind: 'add', paper: null, at, input, star: false, fromSimilar: false, sent: true,
      stop: false, stopAt: null, stopSent: false, ended: Date.now(), status: null,
      destination: i === 0 ? { job, input, list: 'Moons', listId: 'list-fixture' } : null,
    };
  });
  writeStorage('local', key, { v: 1, target: binding, items });
  const requests = open(git);
  requests.start(input);
  await requests.retry(id);
  expect(readStorage('local', key)).toMatchObject({ items: [
    { id: items[0]?.id }, ...items.slice(2).map(({ id }) => ({ id })), { id },
  ] });
});
