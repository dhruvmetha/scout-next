import { expect, test, vi } from 'vitest';
import { loadCatalog } from '../../src/data/catalog';
import { canonicalJson } from '../../src/data/canonical-json';
import { fixtureGit } from '../../src/data/fixture-git';
import { readDailyLedger, saveDailyBundle, type DailyLedger } from '../../src/data/formats/daily';
import { githubReader, type GitHubRequest } from '../../src/data/github';
import { openListMetadata } from '../../src/data/list-metadata';
import { fixtureTarget, openFixtureLibrary } from '../../src/data/library';
import { createPaperActions, writePaperEdit, type CapturedPaperEdit } from '../../src/data/paper-actions';
import { writePinned } from '../../src/data/pinned-write';

const metadataPath = 'papers_database.csv';
const statePath = 'papers_state.csv';
const listsPath = 'reading_lists.json';
const ledgerPath = 'daily_handled.json';
const metadata = 'id,title,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url\r\n'
  + 'hinge,Sample hinge,,,,Folding=about,,\r\nlatch,Sample latch,,,,,,\r\n';
const state = 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed\r\n';
const workerMetadata = metadata + 'pin,Sample pin,,,,,,\r\n';
const remoteState = state + 'hinge,,true,,,,,,,,,,\r\n';
const otherId = '00000000-0000-0000-0000-000000000002';
const operationId = '00000000-0000-0000-0000-000000000001';
const day = '2001-02-03';
const at = day + 'T00:00:00Z';
const card = { paper: 'hinge', pool: 'a'.repeat(64), slot: 'b'.repeat(32) };
const operation: DailyLedger['operations'][string] = {
  paper: card.paper, pool: card.pool, kind: 'read', at, predecessor: null,
  card: { day, interest: 'Folding', slot: card.slot, position: 0 },
  delta: { fields: { is_read: { before: 'false', after: 'true' } }, lists: [] },
};
const canonicalLedger = '{"operations":{"' + operationId + '":'
  + '{"at":"' + at + '","card":{"day":"' + day + '","interest":"Folding","position":0,"slot":"' + card.slot
  + '"},"delta":{"fields":{"is_read":{"after":"true","before":"false"}},"lists":[]},"kind":"read","paper":"hinge","pool":"'
  + card.pool + '","predecessor":null}},"schema":1,"undone":[]}';
const canonicalInterest = (name: string) => name === 'Old Folding' ? 'Folding' : name;

function history(
  fault?: (url: string, init: RequestInit | undefined, send: GitHubRequest) => Promise<Response>,
  target: CapturedPaperEdit['target'] = fixtureTarget,
) {
  const git = fixtureGit({
    [metadataPath]: metadata, [statePath]: state,
    'interests_database.csv': 'interest_name,status,relevance_mapping\nFolding,confirmed,definitely\n',
  });
  const heads: string[] = [];
  const send: GitHubRequest = async (url, init) => {
    expect(new URL(url).pathname.match(/^\/repos\/([^/]+\/[^/]+)/)?.[1]).toBe(target.repo);
    const response = await git(url, init);
    if (init?.method === 'PATCH' && response.ok) heads.push(await reader.head());
    return response;
  };
  const session = openFixtureLibrary(fault ? (url, init) => fault(url, init, send) : send);
  const reader = githubReader(send, target.repo, target.branch, session.signal);
  const paperEdits: CapturedPaperEdit[] = [];
  const actions = createPaperActions(session, edit => { paperEdits.push(edit); }, canonicalInterest);

  async function advance(files: Record<string, string>) {
    await writePinned({
      target, signal: session.signal, message: 'Competing fixture commit', maxAttempts: 1,
      baseline: undefined, local: undefined, checkOwnership() {}, acknowledge() {},
      merge: () => Promise.resolve(Object.entries(files).map(([path, content]) => ({ path, content }))),
      confirms: () => Promise.resolve(false),
    }, send);
  }

  async function capture(id: string, action: Parameters<typeof actions.begin>[1]) {
    const catalog = await loadCatalog(session);
    const paper = catalog.papers.find(row => row.id === id);
    if (!paper) throw new Error('Missing test paper');
    const view = { scope: {}, paper, papers: catalog.papers, lists: catalog.lists };
    const press = actions.begin(view, action);
    if (!press || !('commit' in press) || !press.commit(view)) throw new Error('Missing paper edit');
    const edit = paperEdits.at(-1);
    if (!edit) throw new Error('Missing paper edit');
    return edit;
  }

  const captured = { operationId, card: { ...card, session, epoch: 1, generation: 'c'.repeat(64) }, operation };
  async function files(head: string) {
    return Promise.all([metadataPath, statePath, listsPath, ledgerPath].map(async path =>
      (await reader.readAt(head, path))?.text ?? null));
  }

  return { session, heads, advance, capture, paperEdits, captured, files };
}

function listStorage(wrote?: (key: string) => void) {
  const local = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem(key: string, value: string) { local.set(key, value); wrote?.(key); },
  });
  vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: LockOptions, work: () => unknown) => work() } });
}

test('daily-paired-switch hands off a paused ordinary save and publishes definitions before the pair', async () => {
  const read = Promise.withResolvers<undefined>();
  const resume = Promise.withResolvers<undefined>();
  let pause = false;
  const { session, heads, advance, capture, paperEdits, captured, files } = history(async (url, init, send) => {
    const response = await send(url, init);
    if (pause && url.includes('/contents/' + statePath)) {
      pause = false;
      read.resolve(undefined);
      await resume.promise;
    }
    return response;
  });
  const first = await capture('hinge', { kind: 'strength', interest: 'Old Folding', strength: 'partly' });
  const pending: typeof captured[] = [];
  pause = true;
  const ordinary = writePaperEdit(session, first, canonicalInterest, undefined, () => pending.length > 0);
  await read.promise;

  const save = {
    ...captured, operation: {
      ...operation, kind: 'save' as const, delta: {
        fields: {}, lists: [{ id: 'list-pending-sketches', name: 'Sketches', before: false, after: true, added_at: null }],
      },
    },
  };
  pending.push(save);
  await capture('latch', { kind: 'read' });
  await advance({ [metadataPath]: workerMetadata });
  await advance({ [statePath]: remoteState });
  resume.resolve(undefined);
  const handoff = await ordinary;

  const definitions = JSON.stringify({ schema: 1, lists: {
    'list-sketches': { name: 'Sketches', names: ['Sketches'], created: at, at, interest: null, deleted: false },
  } });
  const pairing = { target: fixtureTarget, paperEdits, canonicalInterest };
  await expect(saveDailyBundle(pending, session.request, session.signal, pairing)).rejects.toThrow('List definitions');
  await advance({ [listsPath]: definitions });
  await saveDailyBundle(pending, session.request, session.signal, pairing);

  expect(handoff).toBe('paired');
  const published = await Promise.all(heads.map(files));
  expect(published).toEqual([
    [workerMetadata, state, null, null],
    [workerMetadata, remoteState, null, null],
    [workerMetadata, remoteState, definitions, null],
    [workerMetadata, state + 'hinge,,true,Sketches,,,,,Folding=partly,,,,\r\nlatch,true,,,,,,,,,,,\r\n',
      definitions, expect.any(String)],
  ]);
  const ledger = readDailyLedger(published[3]?.[3] ?? null);
  expect(ledger.operations[operationId]?.delta.lists).toEqual([
    { id: 'list-sketches', name: 'Sketches', before: false, after: true, added_at: null },
  ]);
});

test.each(['chooser', 'definitions'] as const)('daily-paired-save holds publication when %s changes during the save', async blocker => {
  let pending = false;
  const { session, heads, captured } = history(async (url, init, send) => {
    const response = await send(url, init);
    if (blocker === 'definitions' ? url.includes('/contents/' + ledgerPath) : url.endsWith('/git/commits')) pending = true;
    return response;
  });
  await expect(saveDailyBundle([captured], session.request, session.signal, {
    target: fixtureTarget, [blocker === 'chooser' ? 'chooserOpen' : 'definitionsPending']: () => pending,
  })).rejects.toThrow(blocker === 'chooser' ? 'Finish choosing' : 'List definitions');
  expect(heads).toEqual([]);
});

test('daily-paired-switch stops an ordinary ref move when Daily work arrives after commit preparation', async () => {
  let pending = false;
  const { session, heads, capture } = history(async (url, init, send) => {
    const response = await send(url, init);
    if (init?.method === 'POST' && url.endsWith('/git/commits')) pending = true;
    return response;
  });
  const edit = await capture('latch', { kind: 'read' });
  await expect(writePaperEdit(session, edit, canonicalInterest, undefined, () => pending)).resolves.toBe('paired');
  expect(heads).toEqual([]);
});

test('an ordinary paper save stops after four ref conflicts', async () => {
  let attempts = 0;
  const { session, heads, capture } = history((url, init, send) => {
    if (init?.method !== 'PATCH') return send(url, init);
    attempts++;
    return Promise.resolve(new Response(null, { status: 409 }));
  });
  const edit = await capture('latch', { kind: 'read' });
  await expect(writePaperEdit(session, edit, canonicalInterest)).rejects.toThrow('retry limit');
  expect(attempts).toBe(4);
  expect(heads).toEqual([]);
});

test.each(['paper target', 'paper session', 'Daily session'] as const)('daily-paired-save refuses a different %s before Git I/O', async mismatch => {
  let requests = 0;
  const { session, capture, captured } = history((url, init, send) => {
    requests++;
    return send(url, init);
  });
  const paper = await capture('latch', { kind: 'read' });
  const foreignSignal = new AbortController().signal;
  const paperEdits = [{ ...paper,
    target: mismatch === 'paper target' ? { ...fixtureTarget, repo: 'synthetic/private-papers' } : paper.target,
    signal: mismatch === 'paper session' ? foreignSignal : paper.signal,
  }];
  const daily = { ...captured, card: { ...captured.card, session: {
    signal: mismatch === 'Daily session' ? foreignSignal : session.signal,
  } } };
  requests = 0;
  await expect(saveDailyBundle([daily], session.request, session.signal, { target: fixtureTarget, paperEdits })).rejects.toThrow('Fixture session changed');
  expect(requests).toBe(0);
});

test('daily-paired-save stops before moving the ref when the session is replaced', async () => {
  let moves = 0;
  const { session, captured } = history(async (url, init, send) => {
    if (init?.method === 'PATCH') moves++;
    const response = await send(url, init);
    if (init?.method === 'POST' && url.endsWith('/git/commits')) openFixtureLibrary(send);
    return response;
  });
  await expect(saveDailyBundle([captured], session.request, session.signal, { target: fixtureTarget })).rejects.toThrow('Library session ended');
  expect(moves).toBe(0);
});

test.each([
  ['conflicts', 409, 3, false],
  ['permission loss', 403, 1, false],
  ['no accepted response', 503, 3, false],
  ['ledger only', 503, 3, false],
  ['both files', 503, 1, true],
] as const)('daily-paired-save checks the captured pair after %s', async (mode, status, attempts, confirmed) => {
  let patches = 0;
  const parents: (string | null)[] = [];
  const { session, heads, advance, captured } = history(async (url, init, send) => {
    if (url.includes('/contents/' + metadataPath)) parents.push(new URL(url).searchParams.get('ref'));
    if (init?.method !== 'PATCH') return send(url, init);
    patches++;
    if (mode === 'conflicts') await advance({ [metadataPath]: metadata + 'pin-' + String(patches) + ',Sample pin,,,,,,\r\n' });
    if ((mode === 'ledger only' || mode === 'both files') && patches === 1) {
      await advance({
        [ledgerPath]: canonicalLedger,
        ...(mode === 'both files' && { [statePath]: state + 'hinge,true,,,,,,,,,,,\r\n' }),
      });
    }
    return new Response(null, { status });
  });
  const save = saveDailyBundle([captured], session.request, session.signal, { target: fixtureTarget });
  if (confirmed) await expect(save).resolves.toBeUndefined();
  else await expect(save).rejects.toThrow(status === 403 ? '403' : 'retry limit');
  expect(patches).toBe(attempts);
  if (mode === 'conflicts') {
    expect(heads).toHaveLength(3);
    expect(parents.slice(1)).toEqual(heads.slice(0, 2));
  } else {
    expect(heads).toHaveLength(mode === 'ledger only' || mode === 'both files' ? 1 : 0);
  }
});

test('daily-paired-save proves a lost success after a subsequent worker commit', async () => {
  let patches = 0;
  const { session, heads, advance, captured, files } = history(async (url, init, send) => {
    const response = await send(url, init);
    if (init?.method !== 'PATCH') return response;
    patches++;
    await advance({ [metadataPath]: workerMetadata });
    await advance({ [statePath]: state + 'hinge,true,true,,,,,,,,,,\r\n' });
    throw new TypeError('Lost fixture response');
  }, { repo: 'synthetic/private-papers', branch: 'main' });
  await saveDailyBundle({ schema: 1, operations: { [operationId]: captured.operation }, undone: [] }, session.request, session.signal);
  expect(patches).toBe(1);
  expect(heads).toHaveLength(3);
  const [paired, worker, owner] = await Promise.all(heads.map(files));
  expect(paired?.[1]).toBe(state + 'hinge,true,,,,,,,,,,,\r\n');
  expect(readDailyLedger(paired?.[3] ?? null).operations[operationId]).toEqual(operation);
  expect(worker).toEqual([workerMetadata, paired?.[1], null, paired?.[3]]);
  expect(owner).toEqual([workerMetadata, state + 'hinge,true,true,,,,,,,,,,\r\n', null, paired?.[3]]);
});

test.each([false, true])('daily-paired-save keeps capture order with a second Daily Read: %s', async again => {
  const { session, captured, files } = history();
  const catalog = await loadCatalog(session);
  const original = catalog.papers.find(paper => paper.id === card.paper);
  if (!original) throw new Error('Missing fixture paper');
  const papers: CapturedPaperEdit[] = [];
  const actions = createPaperActions(session, edit => { papers.push(edit); }, canonicalInterest);
  const view = { scope: {}, paper: { ...original, is_read: 'true' }, lists: catalog.lists, papers: catalog.papers };
  expect(actions.begin(view, { kind: 'read' })?.commit(view)).toBeTypeOf('string');

  const second = { ...captured, operationId: otherId, operation: { ...operation, predecessor: operationId } };
  await saveDailyBundle(again ? [captured, second] : [captured], session.request, session.signal, { target: fixtureTarget, paperEdits: papers });
  const [, saved, , ledger] = await files(await session.head());
  expect(saved).toBe(again ? state + 'hinge,true,,,,,,,,,,,\r\n' : state);
  expect(Object.keys(readDailyLedger(ledger ?? null).operations)).toEqual(again ? [operationId, otherId] : [operationId]);
});

test.each([false, true])('daily-paired-save retries a paper delta with an unconfirmed ledger after exhaustion: %s', async exhaust => {
  let loseResponse = true;
  let conflict = exhaust;
  const other = { ...operation, paper: 'latch' };
  const ledger = { schema: 1, operations: { [operationId]: operation, [otherId]: other }, undone: [] };
  const { session, heads, advance, captured, files } = history(async (url, init, send) => {
    if (loseResponse && init?.method === 'PATCH') {
      loseResponse = false;
      await advance({ [ledgerPath]: canonicalJson(ledger), [statePath]: state + 'latch,true,,,,,,,,,,,\r\n' });
      throw new TypeError('Lost fixture response');
    }
    if (conflict && init?.method === 'PATCH') return new Response(null, { status: 409 });
    return send(url, init);
  });
  if (exhaust) {
    await expect(saveDailyBundle([captured], session.request, session.signal, { target: fixtureTarget })).rejects.toThrow('retry limit');
    conflict = false;
  }
  await saveDailyBundle([captured], session.request, session.signal, { target: fixtureTarget });

  expect(heads).toHaveLength(2);
  const [, saved, , handled] = await files(await session.head());
  expect(saved).toBe(state + 'hinge,true,,,,,,,,,,,\r\nlatch,true,,,,,,,,,,,\r\n');
  expect(handled).toBe(canonicalJson(ledger));
});

test.each(['to-read', 'provisional'] as const)('daily-paired-save retains the published ID through Undo for %s', async originalId => {
  const { session, advance, captured, files } = history();
  const name = originalId === 'to-read' ? 'To read' : 'Sketches';
  const list = { name, names: [name], created: at, at, interest: null, deleted: false };
  const change = { id: originalId, name, before: false, after: true, added_at: null };
  const save = {
    ...captured, operation: { ...operation, kind: 'save' as const, delta: { fields: {}, lists: [change] } },
  };
  const sibling = { ...save.operation, delta: { fields: {}, lists: [{ ...change, id: 'published' }] } };
  await advance({
    [listsPath]: JSON.stringify({ schema: 1, lists: { published: list } }),
    ...(originalId === 'to-read' && { [ledgerPath]: canonicalJson({ schema: 1, operations: { [otherId]: sibling }, undone: [] }) }),
  });
  const pairing = { target: fixtureTarget };
  await saveDailyBundle([save], session.request, session.signal, pairing);
  expect(save.operation.delta.lists[0]?.id).toBe('published');

  if (originalId === 'provisional') {
    await advance({ [listsPath]: JSON.stringify({ schema: 1, lists: { published: { ...list, deleted: true } } }) });
  }
  const undo = {
    ...save, operation: { ...save.operation, delta: { fields: {}, lists: [{ ...change, id: originalId }] } },
    undo: true as const, restored: { fields: {}, lists: { [originalId]: false } },
  };
  await saveDailyBundle([undo], session.request, session.signal, pairing);
  const [, saved, , handled] = await files(await session.head());
  expect(saved).toBe(originalId === 'to-read' ? state + 'hinge,,,To read,,,,,,,,,\r\n' : state);
  expect(readDailyLedger(handled ?? null).undone).toEqual([operationId]);
  expect(undo.restored.lists).toEqual({ published: false });
});

test('daily-paired-save uses the matching list definition acknowledged under another ID', async () => {
  const { session, capture, captured, advance, files } = history();
  const edit = await capture('latch', { kind: 'new-list', name: 'Sketches' });
  const definitions = JSON.stringify({ schema: 1, lists: { published: edit.change.list } });
  await advance({ [listsPath]: definitions });
  listStorage();
  try {
    const pairing = { target: fixtureTarget, session, paperEdits: [edit] };
    await saveDailyBundle([captured], session.request, session.signal, pairing);
    const [, saved, lists] = await files(await session.head());
    expect(saved).toContain('latch,,,Sketches,');
    expect(lists).toBe(definitions);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('daily-paired-save retries a failed membership date update after acknowledging paper state', async () => {
  const { session, capture, captured, advance, heads } = history();
  const list = { name: 'Sketches', names: ['Sketches'], created: at, at, interest: null, deleted: false };
  await advance({ [listsPath]: JSON.stringify({ schema: 1, lists: { sketches: list } }) });
  const edit = await capture('latch', { kind: 'save', listId: 'sketches' });
  let writes = 0;
  listStorage(key => {
    if (key.endsWith('scholar_list_meta_v1') && ++writes === 1) throw new Error('Fixture metadata unavailable');
  });
  try {
    const pairing = { target: fixtureTarget, session, paperEdits: [edit] };
    await expect(saveDailyBundle([captured], session.request, session.signal, pairing)).rejects.toThrow('Fixture metadata unavailable');
    expect(edit.membershipDate?.written).toBe(true);
    await saveDailyBundle([captured], session.request, session.signal, pairing);
    const catalog = await loadCatalog(session);
    const metadata = await openListMetadata(session, catalog);
    expect(metadata.listMetadata(list.name, 'sketches')?.added.latch).toBe(edit.membershipDate?.after);
    expect(writes).toBe(2);
    expect(heads).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('daily-paired-save acknowledges the captured queue entries and leaves a newer Undo to publish', async () => {
  const published = Promise.withResolvers<undefined>();
  const resume = Promise.withResolvers<undefined>();
  let pause = false;
  const { session, heads, captured, files, advance } = history(async (url, init, send) => {
    const response = await send(url, init);
    if (pause && init?.method === 'PATCH') {
      pause = false;
      published.resolve(undefined);
      await resume.promise;
    }
    return response;
  });
  const list = { name: 'Sketches', names: ['Sketches'], created: at, at, interest: null, deleted: false };
  await advance({ [listsPath]: JSON.stringify({ schema: 1, lists: { sketches: list } }) });
  pause = true;
  const first: typeof captured = { ...captured, operation: {
    ...operation, kind: 'save', delta: {
      fields: {}, lists: [{ id: 'legacy:Sketches', name: list.name, before: false, after: true, added_at: null }],
    },
  } };
  const second = { ...captured, operationId: otherId, operation: { ...operation, paper: 'latch', pool: 'c'.repeat(64) } };
  const undo = { ...first, undo: true as const, restored: { fields: {}, lists: { 'legacy:Sketches': false } } };
  const pending = new Map([[operationId, first], [otherId, second]]);
  const pairing = { target: fixtureTarget };
  const save = saveDailyBundle(pending, session.request, session.signal, pairing);
  await Promise.race([published.promise, save]);
  pending.set(operationId, undo);
  resume.resolve(undefined);
  await save;

  expect([...pending.values()]).toEqual([undo]);
  expect(Object.keys(undo.restored.lists)).toEqual([undo.operation.delta.lists[0]?.id]);
  await saveDailyBundle(pending, session.request, session.signal, pairing);
  expect(pending.size).toBe(0);
  expect(undo.restored.lists).toEqual({ sketches: false });
  const [, firstHead, secondHead] = await Promise.all(heads.map(files));
  expect(firstHead?.[1]).toBe(state + 'hinge,,,Sketches,,,,,,,,,\r\nlatch,true,,,,,,,,,,,\r\n');
  expect(secondHead?.[1]).toBe(state + 'latch,true,,,,,,,,,,,\r\n');
  expect(readDailyLedger(secondHead?.[3] ?? null).undone).toEqual([operationId]);
});
