import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { canonicalJson } from '../../src/data/canonical-json';
import type { Catalog, Paper } from '../../src/data/catalog';
import { dailyRows, readDailyAt } from '../../src/data/daily-view';
import { fixtureGit } from '../../src/data/fixture-git';
import { readDailyCurrent, type DailyLedger } from '../../src/data/formats/daily';
import { gitBlobSha } from '../../src/data/git-blob';
import { githubReader } from '../../src/data/github';

type Current = Awaited<ReturnType<typeof readDailyCurrent>>;
const head = '1'.repeat(40);
const day = '2001-02-03';
const stamp = day + 'T12:00:00Z';
const manifestPath = 'daily/current.json';
const ledgerPath = 'daily_handled.json';
const repo = 'example-owner/fixture-library';
const base = 'https://api.github.com/repos/' + repo;
const model = { interest: 'Models', level: 'definitely' } as const;
const optics = { interest: 'Optics', level: 'probably' } as const;
const empty: DailyLedger = { schema: 1, operations: {}, undone: [] };
const paper = (id: string, machine_strengths = 'Models=about'): Paper => ({ id, title: id, machine_strengths });
const card = (paper: string, n: number) => ({
  paper, pool: n.toString(16).padStart(64, '0'), slot: n.toString(16).padStart(32, '0'),
});
const catalog = (papers: Paper[], interests = [model, optics]): Catalog => ({
  head, papers, people: [], lists: {},
  interests: interests.map(({ interest, level }) => ({
    interest_name: interest, status: 'confirmed', relevance_mapping: level,
  })),
});
const current = (sections: Current['sections'], blocked: string[] = []): Current => {
  const document = {
    schema: 1, day, generated_at: stamp, library_commit: head, handled_sha256: '0'.repeat(64), sections, blocked,
  } as const;
  return { ...document, generation: createHash('sha256').update(canonicalJson(document)).digest('hex') };
};
const decision = (entry: ReturnType<typeof card>, position: number, at = stamp): DailyLedger['operations'][string] => ({
  paper: entry.paper, pool: entry.pool, kind: 'pass', at, predecessor: null,
  card: { day, interest: model.interest, slot: entry.slot, position },
  delta: { fields: { is_passed: { before: '', after: 'true' } }, lists: [] },
});
const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const selected = card('model', 1);
const manifest = current([{ ...model, cards: [selected] }]);

it('daily-read pins both files when the fixture ref moves between reads', async () => {
  const git = fixtureGit({ [manifestPath]: JSON.stringify(manifest) });
  const signal = new AbortController().signal;
  const h = await githubReader(git, repo, 'main', signal).head();
  const refs: string[] = [];
  const moved = Promise.withResolvers<undefined>();
  const reader = githubReader(async (url, init) => {
    if (url.includes('/git/ref/')) throw new Error('Daily must use the catalog head');
    if (url.includes('/contents/')) refs.push(new URL(url).searchParams.get('ref') ?? '');
    if (url.includes('/contents/' + manifestPath)) {
      const response = await git(url, init);
      const update = await git(base + '/contents/' + ledgerPath, {
        method: 'PUT', body: JSON.stringify({ branch: 'main', message: 'Competing ledger update', content: btoa('{}') }),
      });
      moved.resolve(undefined);
      expect(update.status).toBe(201);
      return response;
    }
    if (url.includes('/contents/' + ledgerPath)) await moved.promise;
    return git(url, init);
  }, repo, 'main', signal);
  await expect(readDailyAt({ ...reader, signal }, { ...catalog([paper('model')]), head: h }))
    .resolves.toEqual({ current: manifest, ledger: empty });
  expect(refs).toEqual([h, h]);
});

it.each([
  ['missing manifest', {}, [paper('model')], null],
  ['missing ledger', { [manifestPath]: JSON.stringify(manifest) }, [paper('model')], manifest],
  ['missing referenced paper', { [manifestPath]: JSON.stringify(manifest) }, [], null],
  ['remotely removed referenced paper', { [manifestPath]: JSON.stringify(manifest) }, [{ ...paper('model'), _goneRemote: 'true' }], null],
] as const)('daily-read handles a %s', async (_name, files, papers, expected) => {
  const signal = new AbortController().signal;
  const reader = githubReader(fixtureGit(files), repo, 'main', signal);
  const library = { ...catalog([...papers]), head: await reader.head() };
  await expect(readDailyAt({ ...reader, signal }, library)).resolves.toEqual({ current: expected, ledger: empty });
});

it.each([
  ['invalid generation', { [manifestPath]: JSON.stringify({ ...manifest, generation: 'a'.repeat(64) }) }],
  ['invalid ledger', { [ledgerPath]: '{}' }],
  ['failed ledger read', {}],
] as const)('daily-read invalidates an accepted card on replacement failure (%s)', async (name, files) => {
  const signal = new AbortController().signal;
  const first = githubReader(fixtureGit({ [manifestPath]: JSON.stringify(manifest) }), repo, 'main', signal);
  const library = { ...catalog([paper('model')]), head: await first.head() };
  let accepted = await readDailyAt({ ...first, signal }, library);
  expect(dailyRows(library, accepted.current, accepted.ledger, model.interest).available).toMatchObject([selected]);

  const git = fixtureGit({ [manifestPath]: JSON.stringify(manifest), ...files });
  const reader = githubReader((url, init) => name === 'failed ledger read' && url.includes('/contents/' + ledgerPath)
    ? Promise.resolve(new Response(null, { status: 503 }))
    : git(url, init), repo, 'main', signal);
  const localLedger = { ...empty, operations: { [uuid(1)]: decision(card('local', 2), 0) }, undone: [uuid(1)] };
  accepted = await readDailyAt({ ...reader, signal, getLocalLedger: () => localLedger },
    { ...library, head: await reader.head() });
  expect(accepted).toMatchObject({ current: null, ledger: localLedger });
  expect(accepted.error).toBeInstanceOf(Error);
  expect(dailyRows(library, accepted.current, accepted.ledger, model.interest).available).toEqual([]);
});

it('daily-read merges a decision and Undo made during the read despite the worker ledger digest', async () => {
  const owner: DailyLedger = { ...empty, operations: { [uuid(1)]: decision(card('owner', 2), 0) } };
  const operations = { [uuid(2)]: decision(card('local', 3), 1) };
  let localLedger = empty;
  const signal = new AbortController().signal;
  const git = fixtureGit({
    [manifestPath]: JSON.stringify(manifest), [ledgerPath]: JSON.stringify(owner),
  });
  const reader = githubReader((url, init) => {
    if (url.includes('/contents/' + manifestPath)) localLedger = { ...empty, operations, undone: [uuid(1)] };
    return git(url, init);
  }, repo, 'main', signal);
  const library = { ...catalog([paper('model')]), head: await reader.head() };
  await expect(readDailyAt({ ...reader, signal, getLocalLedger: () => localLedger }, library)).resolves.toEqual({
    current: manifest, ledger: { schema: 1, undone: [uuid(1)], operations: { ...owner.operations, ...operations } },
  });
});

it('daily-read uses cached ledger bytes only after pinned Contents metadata supplies their SHA and size', async () => {
  const text = JSON.stringify(empty);
  const bytes = new TextEncoder().encode(text);
  const sha = await gitBlobSha(bytes);
  const signal = new AbortController().signal;
  const git = fixtureGit({ [manifestPath]: JSON.stringify(manifest), [ledgerPath]: text });
  let ledgerContents: string | null = null;
  let ledgerDownloads = 0;
  const reader = githubReader((url, init) => {
    if (url.endsWith('/git/blobs/' + sha)) {
      ledgerDownloads++;
      return Promise.resolve(new Response(null, { status: 503 }));
    }
    const request = new URL(url);
    if (request.pathname.endsWith('/contents/' + ledgerPath)) ledgerContents = request.searchParams.get('ref');
    return git(url, init);
  }, repo, 'main', signal);
  const library = { ...catalog([paper('model')]), head: await reader.head() };
  const cache = {
    getFile: (path: string, info: { sha: string; size: number }) => Promise.resolve(
      ledgerContents === library.head && path === ledgerPath && info.sha === sha && info.size === bytes.length ? bytes : null,
    ),
    putFile() { throw new Error('A cache hit needs no write'); },
  };
  await expect(readDailyAt({ ...reader, signal, cache }, library)).resolves.toEqual({ current: manifest, ledger: empty });
  expect(ledgerDownloads).toBe(0);
});

it.each([true, false])('daily-read starts a verified ledger cache write without waiting for storage (valid manifest: %s)', async valid => {
  const doc = valid ? manifest : { ...manifest, generation: '0'.repeat(64) };
  const ledger = JSON.stringify(empty);
  const signal = new AbortController().signal;
  const reader = githubReader(fixtureGit({
    [manifestPath]: JSON.stringify(doc), [ledgerPath]: ledger,
  }), repo, 'main', signal);
  const library = { ...catalog([paper('model')]), head: await reader.head() };
  const write = Promise.withResolvers<boolean>();
  let cached: { path: string; sha: string; text: string } | undefined;
  const cache = {
    getFile: () => Promise.resolve(null),
    putFile(path: string, sha: string, bytes: Uint8Array) {
      cached = { path, sha, text: new TextDecoder().decode(bytes) };
      return write.promise;
    },
  };
  try {
    const accepted = await readDailyAt({ ...reader, signal, cache }, library);
    expect(accepted.current).toEqual(valid ? manifest : null);
    const sha = await gitBlobSha(new TextEncoder().encode(ledger));
    expect(cached).toEqual({ path: ledgerPath, sha, text: ledger });
  } finally {
    write.resolve(true);
  }
});

it('daily-picker puts confirmed core sections first and drops a changed level', () => {
  const changed = { interest: 'Light', level: 'probably' } as const;
  const unconfirmed = { interest: 'Motion', level: 'probably' } as const;
  const library = catalog([]);
  library.interests = [
    ...library.interests,
    { interest_name: changed.interest, relevance_mapping: 'mildly', status: 'confirmed' },
    { interest_name: unconfirmed.interest, relevance_mapping: 'probably', status: 'suggested' },
  ];
  const doc = current([optics, changed, unconfirmed, model].map(s => ({ ...s, cards: [] })));
  expect(dailyRows(library, doc, empty, changed.interest)).toEqual({
    sections: [{ ...model, cards: [] }, { ...optics, cards: [] }], interest: model.interest,
    available: [], rows: [], count: 0,
  });
});

it.each([
  [null, false, optics.interest, 'optical'],
  ['missing', true, model.interest, 'model'],
] as const)('daily-picker falls back for %j (all handled: %s)', (interest, allHandled, chosen, displayed) => {
  const optical = card('optical', 2);
  const library = catalog([
    { ...paper('model'), is_read: 'true' },
    { ...paper('optical', 'Optics=about'), is_read: allHandled ? 'true' : 'false' },
  ]);
  const doc = current([{ ...optics, cards: [optical] }, { ...model, cards: [selected] }]);
  const result = dailyRows(library, doc, empty, interest);
  expect(result.interest).toBe(chosen);
  expect(result.rows.map(row => row.paper)).toEqual([displayed]);
});

it('daily-read rejects a worker manifest that offers a blocked pool', async () => {
  const doc = current(manifest.sections, [selected.pool]);
  await expect(readDailyCurrent(JSON.stringify(doc))).rejects.toThrow('Invalid Daily document');
});

it('daily-wide shows available cards and marks handled papers in manifest order', async () => {
  const entries = [
    card('machine-lane', 1), card('hidden', 2), card('starred', 3), card('saved', 4),
    card('passed', 5), card('read', 6), card('stronger-elsewhere', 8),
    card('touches-only', 9), card('about', 10),
  ];
  const library = catalog([
    { ...paper('machine-lane', 'Models=partly'), user_lists: 'Starting set' },
    { ...paper('hidden'), is_hidden: 'true', is_read: 'true' },
    { ...paper('starred'), is_starred: 'true', is_passed: 'true' },
    { ...paper('saved'), user_lists: 'Field notes' },
    { ...paper('passed'), is_passed: 'true', is_read: 'true' },
    { ...paper('read'), is_read: 'true' },
    paper('stronger-elsewhere', 'Models=partly|Optics=about'),
    paper('touches-only', 'Models=touches'), paper('about', 'Models=about|Optics=about'),
  ]);
  const doc = await readDailyCurrent(JSON.stringify(current([{ ...model, cards: entries }], [card('blocked', 7).pool])));
  const { available, rows, count } = dailyRows(library, doc, empty, model.interest);
  expect(available).toEqual([
    { ...card('machine-lane', 1), day, interest: model.interest, position: 0 },
    { ...card('about', 10), day, interest: model.interest, position: 8 },
  ]);
  expect(rows).toEqual([
    { ...card('machine-lane', 1), position: 0, word: '' },
    { ...card('hidden', 2), position: 1, word: 'Hidden' },
    { ...card('starred', 3), position: 2, word: 'Saved' },
    { ...card('saved', 4), position: 3, word: 'Saved' },
    { ...card('passed', 5), position: 4, word: 'Passed' },
    { ...card('read', 6), position: 5, word: 'Read' },
    { ...card('about', 10), position: 8, word: '' },
  ]);
  expect(count).toBe(7);
});

it('daily-removed-card keeps surviving decisions ahead of replacements without duplicate papers or pools', () => {
  const crossInterest = decision(card('other-interest', 9), 0);
  const otherDay = decision(card('other-day', 8), 0);
  const operations = {
    [uuid(1)]: decision(card('later', 2), 2),
    [uuid(2)]: decision(card('second', 3), 1, stamp.replace('12:', '11:')),
    [uuid(3)]: decision(card('first', 4), 1, stamp.replace('12:', '10:')),
    [uuid(4)]: decision(card('first', 5), 3),
    [uuid(5)]: decision(card('duplicate-pool', 4), 4),
    [uuid(6)]: decision(card('undone', 6), 0),
    [uuid(7)]: decision(card('unhandled', 7), 0),
    [uuid(8)]: { ...otherDay, card: { ...otherDay.card, day: '2001-02-02' } },
    [uuid(9)]: { ...crossInterest, card: { ...crossInterest.card, interest: optics.interest } },
    [uuid(10)]: decision(card('reused-pool', 1), 0),
    [uuid(11)]: decision(card('current-handled', 10), 0),
  };
  const library = catalog([
    ...['first', 'second', 'later', 'undone', 'other-day', 'duplicate-pool', 'reused-pool', 'other-interest', 'current-handled']
      .map(id => ({ ...paper(id, 'Optics=about'), is_passed: 'true' })),
    paper('unhandled'), paper('model'),
  ]);
  const doc = current([{ ...model, cards: [selected, card('other-interest', 9), card('current-handled', 10)] }]);
  const { rows, count } = dailyRows(library, doc, { ...empty, operations, undone: [uuid(6)] }, model.interest);
  expect(rows).toEqual([
    { ...card('first', 4), position: 1, word: 'Passed' },
    { ...card('second', 3), position: 1, word: 'Passed' },
    { ...card('later', 2), position: 2, word: 'Passed' },
    { ...selected, position: 0, word: '' },
    { ...card('current-handled', 10), position: 2, word: 'Passed' },
  ]);
  expect(count).toBe(5);
});
