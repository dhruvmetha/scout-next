import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import seed from '../../public/fixtures/library.json';
import { loadCatalog } from '../../src/data/catalog';
import { fixtureGit } from '../../src/data/fixture-git';
import * as fixtureStore from '../../src/data/fixture-git-store';
import * as workerFiles from '../../src/data/formats/worker-files';
import { githubReader } from '../../src/data/github';
import { openFixtureLibrary } from '../../src/data/library';
import { createPaperActions, writePaperEdit, type CapturedPaperEdit } from '../../src/data/paper-actions';

const papersPath = 'papers_database.csv';
const statePath = 'papers_state.csv';
const peoplePath = 'people_database.csv';
const listPath = 'reading_lists.json';
const tastePath = 'taste.json';
const base = 'https://api.github.com/repos/example-owner/fixture-library';
const relay = '/__test__/git';
const relayRepo = relay + new URL(base).pathname;
const marker = { 'x-scout-fixture-git': '1' };
const now = '2001-02-03T00:00:00Z';
const files = {
  ...seed,
  [statePath]: seed[statePath] + 'garden-signals,,true,Starting set|Field notes|Old name|Field notes,,,,,,,,reason,true\n',
};

beforeEach(() => {
  vi.spyOn(fixtureStore, 'persistentFixtureGit').mockImplementation((loadSeed, signal) => {
    let loaded: Promise<ReturnType<typeof fixtureGit>> | undefined;
    return async (url, init) => {
      loaded ??= loadSeed(init?.signal ?? signal).then(files => {
        expect(files).toEqual(seed);
        return fixtureGit(seed);
      });
      return (await loaded)(url, init);
    };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('opens the public seed from the build base in process', async () => {
  const fetchSeed = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => Promise.resolve(Response.json(seed)));
  vi.stubGlobal('fetch', fetchSeed);
  const library = openFixtureLibrary();
  const catalog = await loadCatalog(library);
  expect(catalog.papers.length).toBeGreaterThan(0);
  expect(fetchSeed.mock.calls).toEqual([[`${import.meta.env.BASE_URL}fixtures/library.json`, { signal: library.signal }]]);
});

it.each(['before', 'after'] as const)('refreshes and saves on the same history with a worker commit %s the merge read', async when => {
  const origin = 'http://127.0.0.1:4173';
  const git = fixtureGit(seed);
  const classicRepo = 'synthetic/private-papers';
  const classic = githubReader(git, classicRepo, 'main', new AbortController().signal);
  async function appendPaper(row: string) {
    const file = await classic.readAt(await classic.head(), papersPath);
    if (!file?.text) throw new Error('Missing fixture papers');
    const response = await git(`https://api.github.com/repos/${classicRepo}/contents/${papersPath}`, {
      method: 'PUT', body: JSON.stringify({ branch: 'main', sha: file.sha, message: 'Worker adds a paper', content: btoa(file.text + row) }),
    });
    expect(response.status).toBe(200);
    return classic.head();
  }

  const race: { before?: string; after?: string } = {};
  let injections = 0;
  const refUpdates: number[] = [];
  vi.stubGlobal('location', new URL(origin));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const request = new URL(url, origin);
    if (request.pathname.endsWith('/fixtures/library.json')) return Response.json(seed, { headers: marker });
    expect(request.origin).toBe(origin);
    expect(request.pathname === relayRepo || request.pathname.startsWith(relayRepo + '/')).toBe(true);
    const target = 'https://api.github.com' + request.pathname.slice(relay.length) + request.search;
    if (request.pathname.endsWith('/contents/' + papersPath) && request.searchParams.get('ref') === race.before) {
      injections++;
      const observed = when === 'after' ? await git(target, init) : undefined;
      race.after = await appendPaper('last-paper,Last paper,,,,,,,\n');
      return observed ?? git(target, init);
    }
    const response = await git(target, init);
    if (init?.method === 'PATCH') refUpdates.push(response.status);
    return response;
  });

  const session = openFixtureLibrary();
  const initial = await loadCatalog(session);
  expect(initial.papers.map(paper => paper.id)).toEqual(['garden-signals']);
  const worker = await appendPaper('worker-paper,Worker paper,,,,,,,\n');
  const refreshed = await loadCatalog(session);
  expect(refreshed.head).toBe(worker);
  expect(refreshed.papers.map(paper => paper.id)).toEqual(['garden-signals', 'worker-paper']);

  const paper = refreshed.papers[0];
  if (!paper) throw new Error('Missing paper for the read action');
  const pending: CapturedPaperEdit[] = [];
  const canonicalInterest = (name: string) => name;
  const actions = createPaperActions(session, edit => { pending.push(edit); }, canonicalInterest);
  const view = { ...refreshed, paper, scope: {} };
  actions.begin(view, { kind: 'read' })?.commit(view);
  const edit = pending[0];
  if (!edit) throw new Error('Missing read action');
  race.before = refreshed.head;
  await writePaperEdit(session, edit, canonicalInterest);

  expect(injections).toBe(1);
  expect(refUpdates).toEqual([422, 200]);
  const tip = await classic.head();
  expect(tip).toBe(await session.head());
  const commit = await git(`https://api.github.com/repos/${classicRepo}/git/commits/${tip}`);
  await expect(commit.json()).resolves.toMatchObject({ parents: [{ sha: race.after }] });
  expect((await classic.readAt(tip, statePath))?.text).toMatch(/^garden-signals,true,/m);
  expect((await classic.readAt(tip, papersPath))?.text).toContain('last-paper,Last paper');
});

it('keeps writes in process when a non-loopback seed forges the relay marker', async () => {
  const fetchSeed = vi.fn(() => Promise.resolve(Response.json(seed, { headers: marker })));
  vi.stubGlobal('location', new URL('https://localhost.scout.example.invalid'));
  vi.stubGlobal('fetch', fetchSeed);
  const session = openFixtureLibrary();
  const result = await session.request(base + '/contents/local.txt', {
    method: 'PUT', body: JSON.stringify({ branch: 'main', message: 'Create local fixture', content: 'e30=' }),
  });
  expect(result.status).toBe(201);
  expect(fetchSeed).toHaveBeenCalledTimes(1);
});

it('fetches the fixed loopback relay with credentials omitted and redirects refused', async () => {
  const origin = 'http://127.0.0.1:4173';
  const ref = '/git/ref/heads/main';
  const send = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json(seed, { headers: marker }))
    .mockRejectedValueOnce(new TypeError('Redirect refused'));
  vi.stubGlobal('location', new URL(origin));
  vi.stubGlobal('fetch', send);
  const session = openFixtureLibrary();
  await expect(session.request(base + ref, {
    credentials: 'include', redirect: 'follow', headers: { Authorization: 'Bearer synthetic-token' },
  })).rejects.toThrow('Redirect refused');
  expect(send).toHaveBeenNthCalledWith(2, `${origin}${relayRepo}${ref}`, expect.objectContaining({
    credentials: 'omit', redirect: 'error',
  }));
  expect(new Headers(send.mock.calls[1]?.[1]?.headers).get('authorization')).toBeNull();
});

it('reads the complete catalog at one head even after the fixture branch advances', async () => {
  const transport = fixtureGit(files);
  const reads = vi.fn(async (url: string, init?: RequestInit) => {
    expect(init?.method ?? 'GET').toBe('GET');
    const response = await transport(url, init);
    if (url.endsWith('/git/ref/heads/main')) {
      const moved = await transport(`${base}/contents/${peoplePath}`, {
        method: 'PUT', body: JSON.stringify({
          branch: 'main', message: 'Add a person', content: btoa('person_key,display_name,status\nsample-person,Sample Person,confirmed\n'),
        }),
      });
      expect(moved.status).toBe(201);
    }
    return response;
  });
  const catalog = await loadCatalog(openFixtureLibrary(reads));
  const urls = reads.mock.calls.map(([url]) => url);
  expect(urls.filter(url => url.endsWith('/git/ref/heads/main'))).toHaveLength(1);
  expect(urls.filter(url => url.includes('/contents/')).sort()).toEqual(
    [...Object.keys(files), 'groups_database.csv', peoplePath, listPath, tastePath].sort().map(path => `${base}/contents/${path}?ref=${catalog.head}`),
  );
  expect(catalog).toMatchObject({
    papers: [{ id: 'garden-signals', title: 'Garden signals', is_starred: 'true' }],
    interests: [{ interest_name: 'Gardens' }], people: [], lists: {},
  });
  expect(catalog.taste).toBeUndefined();
});

it('rejects missing layout-5 state', async () => {
  const incomplete = Object.fromEntries(Object.entries(files).filter(([path]) => path !== statePath));
  await expect(loadCatalog(openFixtureLibrary(fixtureGit(incomplete)))).rejects.toThrow(statePath);
});

it('rejects a groups file without its required columns', async () => {
  const library = openFixtureLibrary(fixtureGit({ ...files, 'groups_database.csv': 'group_name|description\nModels|Sample\n' }));
  await expect(loadCatalog(library)).rejects.toThrow('groups_database.csv is missing a required column.');
});

it.each(['{}', new Uint8Array([255])])('uses neutral ranking for a malformed taste snapshot (%j)', async (taste) => {
  const catalog = await loadCatalog(openFixtureLibrary(fixtureGit({ ...files, [tastePath]: taste })));
  expect(catalog.taste).toBeUndefined();
});

it('matches the worker taste digest with padded stars and intentionally keeps pre-rename names after a Classic rename', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
  const person = 'person_key,display_name,status\nexample-person,Example Person,confirmed\n';
  const list = { name: 'Field notes', names: ['Old name', 'Field notes'], created: now, at: now, interest: null, deleted: false };
  const textHash = await workerFiles.sha256(JSON.stringify(['Garden signals', 'Made-up abstract']));
  const taste = {
    format: 'scout-taste-v1', recipe: 'cosine-contrast-weak-pass-v1', model: 'Qwen/Qwen3-Embedding-0.6B',
    revision: '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3', dim: 1024, preprocessing: 'qr-scholar-v1:document:512',
    generated_at: now, feedback_digest: 'b03e69f2b22a55295784328f9b3c0a9001532246de5b0ccdb477770416c1cdc5',
    counts: { liked: 3, not_for_me: 3 }, scores: { 'garden-signals': [textHash, 0.5] },
  };
  const catalog = await loadCatalog(openFixtureLibrary(fixtureGit({
    ...seed,
    'papers_database.csv': seed['papers_database.csv'] + 'hidden-garden,Hidden garden,,,,,,,\n',
    [statePath]: seed[statePath]
      + 'garden-signals,," true",To read|Old name|Starting set|Old name|🌱|\uE000,,,,,,,,reason,true\n'
      + 'hidden-garden,," true",Old name,,,true,,,,,,\n',
    [peoplePath]: person, [listPath]: JSON.stringify({ schema: 1, lists: { field: list } }),
    [tastePath]: JSON.stringify(taste),
  })));
  expect(catalog.people).toMatchObject([{ display_name: 'Example Person' }]);
  expect(catalog.lists).toEqual({ field: list });
  expect(catalog.taste).toEqual({ generated_at: now, scores: new Map([['garden-signals', 0.5]]) });
});

it('discards taste validation that finishes after the reader is replaced', async () => {
  const started = Promise.withResolvers<undefined>();
  const validation = Promise.withResolvers<Awaited<ReturnType<typeof workerFiles.readTaste>>>();
  vi.spyOn(workerFiles, 'readTaste').mockImplementation(() => {
    started.resolve(undefined);
    return validation.promise;
  });
  const pending = expect(loadCatalog(openFixtureLibrary(fixtureGit({ ...files, [tastePath]: '{}' }))))
    .rejects.toThrow('Library session ended');
  await started.promise;
  openFixtureLibrary(fixtureGit(files));
  validation.resolve({ generated_at: now, scores: new Map([['garden-signals', 0.5]]) });
  await pending;
});
