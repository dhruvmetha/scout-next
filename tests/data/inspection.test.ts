import { afterEach, expect, it, vi } from 'vitest';
import { openFixtureLibrary, openInspection } from '../../src/data/library';

const token = 'example_read_only_token';
const key = 'sx-preview-inspection-token';
const base = 'https://api.github.com/repos/dhruvmetha/scholar-dashboard-data';
const fixtureBase = 'https://api.github.com/repos/example-owner/fixture-library';
const head = 'a'.repeat(40);
const ref = '/git/ref/heads/main';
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
    throw new Error(`Unexpected ${init?.method ?? 'GET'} ${url}`);
  });
}

function invoke(session: ReturnType<typeof openInspection>, url: unknown, method: string): unknown {
  const request: unknown = Reflect.get(session, 'request');
  if (typeof request !== 'function') throw new Error('The session request boundary is missing');
  return Reflect.apply(request, session, [url, { method }]);
}

afterEach(() => vi.unstubAllGlobals());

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

it('blocks polling a pending fixture request on inspection reconnect', async () => {
  profile();
  const send = recorder();
  const session = openInspection(token, storageName, send);
  const reconnect = () => invoke(session, `${base}/contents/requests/${job}.status.json?ref=${head}`, 'GET');
  await expect(reconnect()).rejects.toThrow('Inspection request denied');
  expect(send).not.toHaveBeenCalled();
});

it('refuses a redirected response', async () => {
  profile();
  const response = Response.json({ full_name: 'dhruvmetha/scholar-dashboard-data', private: true });
  Object.defineProperty(response, 'redirected', { value: true });
  const send = vi.fn().mockResolvedValue(response);
  await expect(openInspection(token, storageName, send).head()).rejects.toThrow('Unexpected GitHub response');
});

it.each(['sign-out', 'switch to fixtures'])('invalidates an in-flight inspection read on %s', async (change) => {
  const storage = profile();
  const response = Promise.withResolvers<Response>();
  const send = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => response.promise);
  const session = openInspection(token, storageName, send);
  const pending = session.readAt(head, 'papers_database.csv');
  const signal = send.mock.calls[0]?.[1]?.signal;
  if (change === 'sign-out') session.signOut();
  else openFixtureLibrary(recorder());
  expect(signal?.aborted).toBe(true);
  send.mockClear();
  await expect(invoke(session, `${base}/git/trees`, 'POST')).rejects.toThrow('Library session ended');
  response.resolve(Response.json({ type: 'file', path: 'papers_database.csv', sha: 'b'.repeat(40), size: 1 }));
  await expect(pending).rejects.toThrow('Library session ended');
  expect(send).not.toHaveBeenCalled();
  expect(storage.removeItem.mock.calls).toEqual(change === 'sign-out' ? [[key]] : []);
});
