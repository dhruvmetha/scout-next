import { afterEach, expect, it, vi } from 'vitest';
import seed from '../../public/fixtures/library.json';
import { loadCatalog } from '../../src/data/catalog';
import { fixtureGit } from '../../src/data/fixture-git';
import * as workerFiles from '../../src/data/formats/worker-files';
import { openFixtureLibrary } from '../../src/data/library';

const statePath = 'papers_state.csv';
const peoplePath = 'people_database.csv';
const listPath = 'reading_lists.json';
const tastePath = 'taste.json';
const base = 'https://api.github.com/repos/example-owner/fixture-library';
const now = '2001-02-03T00:00:00Z';
const files = {
  ...seed,
  [statePath]: seed[statePath] + 'garden-signals,,true,Starting set|Field notes|Old name|Field notes,,,,,,,,reason,true\n',
};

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
    [...Object.keys(files), peoplePath, listPath, tastePath].sort().map(path => `${base}/contents/${path}?ref=${catalog.head}`),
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
