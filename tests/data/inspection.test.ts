import { afterEach, expect, it, vi } from 'vitest';
import seed from '../../public/fixtures/library.json';
import { loadCatalog } from '../../src/data/catalog';
import { fixtureGit } from '../../src/data/fixture-git';
import { gitBlobSha } from '../../src/data/git-blob';
import { openFixtureLibrary, openInspection } from '../../src/data/library';
import { openReaderVault } from '../../src/data/reader-vault';
import { lockStorage, signOutStorage } from '../../src/platform/database';

vi.mock('../../src/platform/database', async (load) => ({
  ...await load<typeof import('../../src/platform/database')>(),
  lockStorage: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  signOutStorage: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
}));

const token = 'example_read_only_token';
const key = 'sx-preview-inspection-token';
const base = 'https://api.github.com/repos/dhruvmetha/scholar-dashboard-data';
const fixtureBase = 'https://api.github.com/repos/example-owner/fixture-library';
const head = 'a'.repeat(40);
const ref = '/git/ref/heads/main';
const paperPath = 'papers_database.csv';
const contents = `${base}/contents/${paperPath}?ref=${head}`;
const sha = 'c1b0730e0133447badcfd47fd144e254807b06e1';
const blob = `${base}/git/blobs/${sha}`;
const candidate = 'example_replacement_token';
const job = '1'.repeat(32);
const storageName = (name: string) => `sx-preview-${name}`;

function profile() {
  const values = new Map([[key, token], ['gh_pat', 'example_owner_token'], ['sx-preview-outbox', 'example_pending_work']]);
  const storage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    removeItem: vi.fn((key: string) => values.delete(key)),
  };
  vi.stubGlobal('localStorage', storage);
  return storage;
}

function recorder(push?: boolean) {
  return vi.fn((url: string, init?: RequestInit) => {
    if (url === base) {
      return Promise.resolve(Response.json({
        full_name: 'dhruvmetha/scholar-dashboard-data', private: true,
        ...(push === undefined ? {} : { permissions: { push } }),
      }));
    }
    if (url === base + ref) return Promise.resolve(Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha: head } }));
    if (url === contents) return Promise.resolve(Response.json({ type: 'file', path: paperPath, sha, size: 1 }));
    if (url === blob) return Promise.resolve(new Response('x'));
    throw new Error(`Unexpected ${init?.method ?? 'GET'} ${url}`);
  });
}

function invoke(session: ReturnType<typeof openInspection>, url: unknown, method: string): unknown {
  const request: unknown = Reflect.get(session, 'request');
  if (typeof request !== 'function') throw new Error('The session request boundary is missing');
  return Reflect.apply(request, session, [url, { method }]);
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('starts on in-process fixtures even with an inspection token and pending work in storage', async () => {
  const storage = profile();
  const send = recorder();
  vi.stubGlobal('fetch', send);
  const fixtureGit = (url: string, init?: RequestInit) => {
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    if (url === fixtureBase + ref) return Promise.resolve(Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha: head } }));
    throw new Error(`Unexpected fixture ${url}`);
  };
  expect(await openFixtureLibrary(fixtureGit).head()).toBe(head);
  expect(send).not.toHaveBeenCalled();
  expect(storage.getItem).not.toHaveBeenCalled();
});

it('explicitly opens with Contents read access and only reads the dedicated token key', async () => {
  const storage = profile();
  const send = recorder();
  const session = openInspection(undefined, storageName, send);
  expect(await session.head()).toBe(head);
  expect(storage.getItem.mock.calls).toEqual([[key]]);
  expect(send.mock.calls.map(([url]) => url)).toEqual([base, base + ref]);
  for (const [, init] of send.mock.calls) {
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store', redirect: 'error', credentials: 'omit' });
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
  }
});

it.each([
  ['create a tree', `${base}/git/trees`, 'POST'],
  ['create a blob', `${base}/git/blobs`, 'POST'],
  ['create a commit', `${base}/git/commits`, 'POST'],
  ['move a branch', `${base}/git/refs/heads/main`, 'PATCH'],
  ['write using an allowed Contents route', `${base}/contents/papers_database.csv?ref=${head}`, 'PUT'],
  ['delete a file', `${base}/contents/papers_database.csv?ref=${head}`, 'DELETE'],
  ['create a request', `${base}/contents/requests/${job}.json`, 'PUT'],
  ['stop a request', `${base}/contents/requests/${job}.stop.json`, 'PUT'],
  ['change the bridge', 'https://bridge.example.invalid/pair', 'POST'],
  ['deliver a copy', 'https://bridge.example.invalid/copy', 'POST'],
  ['call a model', 'https://api.anthropic.com/v1/messages', 'POST'],
  ['follow a URL supplied in library data', 'https://papers.example.invalid/example.pdf', 'GET'],
  ['read from the raw host', 'https://raw.githubusercontent.com/example-owner/example-library/main/example.csv', 'GET'],
  ['read the media repo', 'https://api.github.com/repos/dhruvmetha/scholar-dashboard-media', 'GET'],
  ['read another branch', `${base}/git/ref/heads/other`, 'GET'],
  ['read mutable Contents', `${base}/contents/papers_database.csv?ref=main`, 'GET'],
  ['read a disguised path', `${base}/contents/annotations/%2e%2e/papers_database.csv?ref=${head}`, 'GET'],
  ['read an unclassified blob directly', blob, 'GET'],
])('denies a direct command to %s before sending', async (_action, url, method) => {
  profile();
  const send = recorder();
  const session = openInspection(token, storageName, send);
  await expect(invoke(session, url, method)).rejects.toThrow('Inspection request denied');
  expect(send).not.toHaveBeenCalled();
});

it('denies writes with a token that has push permission', async () => {
  const storage = profile();
  const send = recorder(true);
  const stronger = 'example_write_token';
  const session = openInspection(stronger, storageName, send);
  expect(await session.head()).toBe(head);
  expect(storage.getItem(key)).toBe(token);
  await session.readAt(head, paperPath);
  expect(storage.setItem.mock.calls).toEqual([[key, stronger]]);
  send.mockClear();
  await expect(invoke(session, `${base}/git/trees`, 'POST')).rejects.toThrow('Inspection request denied');
  expect(send).not.toHaveBeenCalled();
});

it('rejects a URL-like value passed through an unchecked command', async () => {
  profile();
  const send = recorder();
  const session = openInspection(token, storageName, send);
  const url = {
    startsWith: () => true,
    slice: () => `/git/blobs/${head}`,
    toString: () => 'https://outside.example.invalid/',
  };
  await expect(invoke(session, url, 'GET')).rejects.toThrow('Inspection request denied');
  expect(send).not.toHaveBeenCalled();
});

it('invalidates a queued fixture retry when inspection opens', async () => {
  profile();
  const fixture = recorder();
  const send = recorder();
  const library = openFixtureLibrary(fixture);
  const replay = () => library.request(`${fixtureBase}/git/trees`, { method: 'POST' });
  openInspection(token, storageName, send);
  await expect(replay()).rejects.toThrow('Library session ended');
  expect(fixture).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('passes a caller abort through the fixture session without ending the library', async () => {
  const caller = new AbortController();
  const received = Promise.withResolvers<AbortSignal | null | undefined>();
  const release = Promise.withResolvers<undefined>();
  const session = openFixtureLibrary(async (_url, init) => {
    received.resolve(init?.signal);
    await release.promise;
    init?.signal?.throwIfAborted();
    return new Response(null);
  });
  const result = session.request(fixtureBase + '/git/refs/heads/main', { method: 'PATCH', signal: caller.signal });
  const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
  const signal = await received.promise;
  caller.abort();
  release.resolve(undefined);
  await rejected;
  expect(signal?.aborted).toBe(true);
  expect(session.signal.aborted).toBe(false);
});

it('blocks polling a pending fixture request on inspection reconnect', async () => {
  profile();
  const send = recorder();
  const session = openInspection(token, storageName, send);
  const reconnect = () => invoke(session, `${base}/contents/requests/${job}.status.json?ref=${head}`, 'GET');
  await expect(reconnect()).rejects.toThrow('Inspection request denied');
  expect(send).not.toHaveBeenCalled();
});

it('denies annotation reads for startup, Paper open, retry and reconnect', async () => {
  profile();
  const send = recorder();
  const session = openInspection(token, storageName, send);
  expect(() => { Reflect.apply(openReaderVault, undefined, [session]); }).toThrow('Notes require a fixture session');
  const commit = await session.head();
  send.mockClear();
  for (const file of ['_vault.json', 'invented-paper.json', 'invented-paper.json']) {
    await expect(session.readAt(commit, `annotations/${file}`)).rejects.toThrow('Inspection request denied');
  }
  const reconnected = openInspection(token, storageName, send);
  await expect(invoke(reconnected, `${base}/contents/annotations/_index.json?ref=${commit}`, 'GET'))
    .rejects.toThrow('Inspection request denied');
  expect(send).not.toHaveBeenCalled();
});

it('refuses a redirected response', async () => {
  profile();
  const response = Response.json({ full_name: 'dhruvmetha/scholar-dashboard-data', private: true });
  Object.defineProperty(response, 'redirected', { value: true });
  const send = vi.fn().mockResolvedValue(response);
  await expect(openInspection(token, storageName, send).head()).rejects.toThrow('Unexpected GitHub response');
});

it('persists a replacement once after the pinned paper blob is verified', async () => {
  const storage = profile();
  const send = recorder();
  const steps = new Map([base, base + ref, contents, blob].map(url => [url, {
    started: Promise.withResolvers<undefined>(), release: Promise.withResolvers<undefined>(),
  }]));
  const session = openInspection(candidate, storageName, async (url, init) => {
    const step = steps.get(url);
    step?.started.resolve(undefined);
    await step?.release.promise;
    return send(url, init);
  });
  const reading = session.head().then(commit => session.readAt(commit, paperPath));
  const checked = expect(reading).resolves.toMatchObject({ sha, text: 'x' });
  for (const { started, release } of steps.values()) {
    await started.promise;
    expect(storage.getItem(key)).toBe(token);
    release.resolve(undefined);
  }
  await checked;
  expect(storage.getItem(key)).toBe(candidate);
  await session.readAt(head, paperPath);
  expect(storage.setItem.mock.calls).toEqual([[key, candidate]]);
});

it.each([
  [403, 'Resource not accessible by personal access token', true],
  [503, 'Temporarily unavailable', false],
])('keeps the saved credential when required Contents returns %i', async (status, message, refused) => {
  const storage = profile();
  const send = recorder();
  const session = openInspection(candidate, storageName, (url, init) => url === contents
    ? Promise.resolve(Response.json({ message }, { status })) : send(url, init));
  const commit = await session.head();
  await expect(session.readAt(commit, paperPath)).rejects.toMatchObject({ status });
  expect(session.signal.aborted).toBe(refused);
  expect(storage.getItem(key)).toBe(token);
  expect(storage.setItem).not.toHaveBeenCalled();
});

it('does not validate a pasted credential with a read made before its head check', async () => {
  const storage = profile();
  const session = openInspection(candidate, storageName, recorder());
  await session.readAt(head, paperPath);
  await session.head();
  expect(storage.getItem(key)).toBe(token);
});

it.each(['lock', 'sign-out', 'switch to fixtures'])('invalidates an in-flight inspection read on %s', async (change) => {
  const storage = profile();
  const send = vi.fn(fixtureGit(seed));
  const paperSha = await gitBlobSha(new TextEncoder().encode(seed[paperPath]));
  const started = Promise.withResolvers<AbortSignal | null | undefined>();
  const bytes = Promise.withResolvers<undefined>();
  const session = openInspection(candidate, storageName, async (url, init) => {
    if (url === `${base}/git/blobs/${paperSha}`) {
      started.resolve(init?.signal);
      await bytes.promise;
    }
    return send(url, init);
  });
  const publish = vi.fn();
  const pending = expect(loadCatalog(session).then(publish)).rejects.toThrow('Library session ended');
  const signal = await started.promise;
  expect(signal).toBe(session.signal);
  if (change === 'sign-out') await session.signOut();
  else if (change === 'lock') await session.lock();
  else openFixtureLibrary(recorder());
  expect(signal?.aborted).toBe(true);
  const calls = send.mock.calls.length;
  await expect(invoke(session, `${base}/git/trees`, 'POST')).rejects.toThrow('Library session ended');
  expect(send).toHaveBeenCalledTimes(calls);
  bytes.resolve(undefined);
  await pending;
  expect(publish).not.toHaveBeenCalled();
  expect(storage.setItem).not.toHaveBeenCalled();
  expect(storage.removeItem.mock.calls).toEqual(change === 'sign-out' ? [[key]] : []);
  if (change === 'sign-out') expect(vi.mocked(signOutStorage).mock.calls[0]?.[0].signal).toBe(signal);
  if (change === 'lock') expect(vi.mocked(lockStorage).mock.calls[0]?.[0].signal).toBe(signal);
});

it('ignores lock and sign-out from an old handle after replacement', async () => {
  const storage = profile();
  const old = openInspection(token, storageName, recorder());
  const current = openInspection(candidate, storageName, recorder());
  await current.readAt(await current.head(), paperPath);
  await old.lock();
  await old.signOut();
  expect(lockStorage).not.toHaveBeenCalled();
  expect(signOutStorage).not.toHaveBeenCalled();
  expect(storage.getItem(key)).toBe(candidate);
  expect(current.signal.aborted).toBe(false);
});

it('waits for old storage erasure before authorizing a new session', async () => {
  profile();
  const erasure = Promise.withResolvers<undefined>();
  vi.mocked(signOutStorage).mockReturnValueOnce(erasure.promise);
  const ending = openFixtureLibrary(recorder()).signOut();
  const send = recorder();
  const session = openInspection(candidate, storageName, send);
  const reading = session.head();
  await vi.waitFor(() => { expect(signOutStorage).toHaveBeenCalledOnce(); });
  expect(send).not.toHaveBeenCalled();
  erasure.resolve(undefined);
  await ending;
  await expect(reading).resolves.toBe(head);
});
