import { expect, it, vi } from 'vitest';
import type { Catalog } from '../../src/data/catalog';
import { createDailyActions, type DailyActionView } from '../../src/data/daily-actions';
import { dailyRows } from '../../src/data/daily-view';
import { fixtureGit } from '../../src/data/fixture-git';
import { readDailyLedger, type DailyLedger } from '../../src/data/formats/daily';
import { openFixtureLibrary } from '../../src/data/library';
import { openListMetadata } from '../../src/data/list-metadata';
import { writeStorage } from '../../src/platform/storage';

const day = '2001-02-03';
const at = day + 'T12:00:00Z';
const card = { paper: 'hinge', slot: '1'.repeat(32), pool: '1'.repeat(64) };
const other = { paper: 'latch', slot: '2'.repeat(32), pool: '2'.repeat(64) };
const section = { interest: 'Folding', level: 'definitely', cards: [card, other] } as const;
const manifest = {
  schema: 1, day, generated_at: at, generation: 'a'.repeat(64), library_commit: 'c'.repeat(40),
  handled_sha256: 'd'.repeat(64), blocked: [], sections: [{ ...section, cards: [...section.cards] }],
} satisfies NonNullable<DailyActionView['current']>;
const empty = readDailyLedger(null);

const previousId = '00000000-0000-4000-8000-000000000042';
const previousRead: DailyLedger['operations'][string] = {
  paper: card.paper, pool: card.pool, kind: 'read', at, predecessor: null,
  card: { day, interest: section.interest, slot: card.slot, position: 0 },
  delta: { fields: { is_read: { before: '', after: 'true' } }, lists: [] },
};

function setup(lists: Catalog['lists'] = {}) {
  const session = new AbortController();
  const catalog: Catalog = {
    head: manifest.library_commit, lists, people: [],
    interests: [{ interest_name: section.interest, status: 'confirmed', relevance_mapping: section.level }],
    papers: [
      { id: card.paper, title: 'Sample hinge', source_ref: 'quickread:fixture:star:seed', machine_strengths: 'Folding=about', hide_reason: '' },
      { id: other.paper, title: 'Sample latch', machine_strengths: 'Folding=about' },
    ],
  };
  const view: DailyActionView = {
    owner: { session, epoch: 1 }, catalog, current: manifest, interest: section.interest, selected: card,
  };
  const actions = createDailyActions();
  actions.reconcile(view, empty);
  return { actions, view };
}

function replacement(view: DailyActionView, next: typeof card) {
  return { ...view, selected: next, current: { ...manifest, sections: [{ ...section, cards: [next] }] } };
}

function list(name: string) {
  return { name, names: [name], created: at, at, interest: null, deleted: false };
}

it.each([
  ['owner session', (view: DailyActionView) => ({ ...view, owner: { session: new AbortController(), epoch: 1 } })],
  ['owner epoch', (view: DailyActionView) => ({ ...view, owner: view.owner && { ...view.owner, epoch: 2 } })],
  ['generation', (view: DailyActionView) => ({ ...view, current: { ...manifest, generation: 'b'.repeat(64) } })],
  ['interest', (view: DailyActionView) => {
    const second = { ...section, interest: 'Joints', cards: [card] };
    return { ...view, interest: second.interest, current: { ...manifest, sections: [...manifest.sections, second] },
      catalog: { ...view.catalog, interests: [...view.catalog.interests,
        { interest_name: second.interest, status: 'confirmed', relevance_mapping: second.level }],
      papers: view.catalog.papers.map(paper => ({ ...paper, machine_strengths: 'Folding=about|Joints=about' })) } };
  }],
  ['slot', (view: DailyActionView) => replacement(view, { ...card, slot: other.slot })],
  ['pool', (view: DailyActionView) => replacement(view, { ...card, pool: other.pool })],
  ['paper', (view: DailyActionView) => replacement(view, { ...card, paper: other.paper })],
  ['selection', (view: DailyActionView) => ({ ...view, selected: other })],
  ['availability', (view: DailyActionView) => ({ ...view, current: null })],
  ['authorization', (view: DailyActionView) => ({ ...view, owner: null })],
] as const)('daily-stale-action invalidates a held press when %s changes', (_reason, change) => {
  const { actions, view } = setup();
  const press = actions.begin('pass');
  expect(press).toBeTypeOf('string');
  actions.reconcile(change(view));
  actions.reconcile(view);
  expect(actions.commit(press)).toBeUndefined();
  expect(actions.getState().pending).toEqual([]);
  expect(actions.getState().view?.catalog.papers).toEqual(view.catalog.papers);
});

it('daily-stale-action invalidates a press when the captured field changes and returns to its old value', () => {
  const { actions, view } = setup();
  const press = actions.begin('read');
  const papers = view.catalog.papers.map(paper => paper.id === card.paper ? { ...paper, is_read: 'false' } : paper);
  actions.reconcile({ ...view, catalog: { ...view.catalog, papers } });
  actions.reconcile(view);
  expect(actions.commit(press)).toBeUndefined();
  expect(actions.getState().pending).toEqual([]);
});

it('daily-stale-action consumes the press and rejects repeated clicks on a handled card', () => {
  const { actions } = setup();
  const press = actions.begin('pass');
  expect(actions.commit(press)).toBe(press);
  expect(actions.commit(press)).toBeUndefined();
  expect(actions.begin('pass')).toBeUndefined();
  expect(actions.getState().pending).toHaveLength(1);
});

it('daily-stale-action ignores an old acknowledgement after replacement and Undo', async () => {
  const { actions } = setup();
  const id = actions.commit(actions.begin('pass'));
  const sent = actions.getState().pending[0];
  if (!id || !sent) throw new Error('Missing fixture decision');
  const decided = actions.getState().view;
  if (!decided) throw new Error('Missing fixture view');
  actions.reconcile(replacement(decided, other));
  expect(await actions.undo(id)).toBe(true);
  const replacementId = actions.commit(actions.begin('read'));
  expect(replacementId).toBeTypeOf('string');
  actions.acknowledge(sent);
  expect(actions.getState().pending.map(edit => edit.operationId)).toEqual([id, replacementId]);
  expect(actions.getState().view?.selected).toEqual(other);
  expect(actions.getState().view?.catalog.papers[1]?.is_passed).toBeUndefined();
});

it.each(['reranked', 'deleted', 'missing'] as const)('daily-swipe uses the down-time destination when it is %s', change => {
  const { actions, view } = setup({ a: list('Samples'), b: list('Fixtures') });
  const seed = { id: 'seed', title: 'Sample seed', user_lists: 'Samples' };
  const catalog = { ...view.catalog, papers: [...view.catalog.papers, seed] };
  actions.reconcile({ ...view, catalog });
  const press = actions.begin('swipe');
  const next = change === 'missing' ? { b: list('Fixtures') }
    : { ...catalog.lists, a: { ...list('Samples'), deleted: change === 'deleted' } };
  actions.reconcile({ ...view, catalog: { ...catalog, lists: next, papers: [...view.catalog.papers, { ...seed, user_lists: 'Fixtures' }] } });
  expect(actions.commit(press, 'save')).toBe(change === 'reranked' ? press : undefined);
  expect(actions.getState().pending[0]?.operation.delta.lists).toEqual(change === 'reranked'
    ? [{ id: 'a', name: 'Samples', before: false, after: true, added_at: null }] : undefined);
});

it('daily-swipe saves into a live legacy list without a metadata reader', () => {
  const { actions, view } = setup();
  const seed = { id: 'seed', title: 'Sample seed', user_lists: 'Samples' };
  actions.reconcile({ ...view, catalog: { ...view.catalog, papers: [...view.catalog.papers, seed] } });
  const press = actions.begin('swipe');
  expect(actions.commit(press, 'save')).toBe(press);
  expect(actions.getState().pending[0]?.operation.delta.lists).toMatchObject([{ id: 'legacy:Samples', name: 'Samples' }]);
});

it('daily-undo respects the stable Reading list ID used by a concurrent Classic save', async () => {
  const { actions } = setup({ reading: list('To read') });
  const id = actions.commit(actions.begin('swipe'), 'save');
  const { pending: [saved], view } = actions.getState();
  if (!id || !saved || !view) throw new Error('Missing fixture decision');
  const classic = { ...saved.operation,
    delta: { fields: {}, lists: [{ id: 'reading', name: 'To read', before: false, after: true, added_at: null }] },
  };
  actions.reconcile(view, { ...empty, operations: { [previousId]: classic } });
  expect(await actions.undo(id)).toBe(true);
  expect(actions.getState().view?.catalog.papers[0]?.user_lists).toBe('To read');
  expect(saved.operation.delta.lists[0]?.id).toBe('reading');
});

it('daily-undo treats a decision received during a press as a predecessor at release', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(at);
    const { actions, view } = setup();
    const press = actions.begin('read');
    const releaseTime = day + 'T13:00:00Z';
    vi.setSystemTime(releaseTime);
    actions.reconcile(view, { ...empty, operations: { [previousId]: previousRead } });
    const id = actions.commit(press);
    if (!id) throw new Error('Missing fixture decision');
    expect(actions.getState().ledger.operations[id]).toMatchObject({
      at: releaseTime, predecessor: previousId, predecessors: [previousId],
    });
    expect(await actions.undo(id)).toBe(true);
    expect(actions.getState().view?.catalog.papers[0]?.is_read).toBe('');
  } finally {
    vi.useRealTimers();
  }
});

it('daily-undo can retract a decision loaded after restart', async () => {
  const { actions, view } = setup();
  const papers = view.catalog.papers.map(paper => paper.id === card.paper ? { ...paper, is_read: 'true' } : paper);
  actions.reconcile(replacement({ ...view, catalog: { ...view.catalog, papers } }, other),
    { ...empty, operations: { [previousId]: previousRead } });
  expect(await actions.undo(previousId)).toBe(true);
  expect(actions.getState().ledger.undone).toEqual([previousId]);
  expect(actions.getState().view?.selected).toEqual(other);
  expect(actions.getState().view?.catalog.papers[0]?.is_read).toBe('');
});

it('groups Save ticks under one UUID and keeps tick Undo inside the original chooser', async () => {
  const { actions } = setup({ a: list('Samples') });
  const chooser = actions.commit(actions.begin('chooser'));
  const first = actions.chooserChange(chooser, 'to-read');
  expect(first).toBeDefined();
  expect(actions.getState().view?.catalog.papers[0]?.user_lists).toBe('To read');
  const firstEdit = actions.getState().pending[0];
  if (!firstEdit || !chooser) throw new Error('Missing pending Save tick');
  expect(firstEdit.operationId).toBe(chooser);
  expect(readDailyLedger(JSON.stringify(actions.getState().ledger)).operations[chooser]).toEqual(firstEdit.operation);
  expect(actions.getState()).toMatchObject({ sendable: [] });
  actions.acknowledge(firstEdit);
  expect(actions.getState().pending).toEqual([firstEdit]);
  expect(actions.chooserChange(chooser, 'a')).toBeDefined();
  expect(first?.undo()).toBe(true);
  expect(actions.chooserChange(chooser, 'to-read')).toBeDefined();
  expect(first?.undo()).toBe(false);
  expect(actions.chooserClose(chooser)).toBe(chooser);
  expect(first?.undo()).toBe(false);
  const { pending } = actions.getState();
  expect(pending).toHaveLength(1);
  expect(pending[0]?.operation.delta.lists).toEqual([
    { id: 'to-read', name: 'To read', before: false, after: true, added_at: null },
    { id: 'a', name: 'Samples', before: false, after: true, added_at: null },
  ]);
  expect(actions.getState()).toMatchObject({ sendable: pending });
  expect(await actions.undo(chooser)).toBe(true);
  expect(actions.getState().view?.catalog.papers[0]?.user_lists).toBe('');
});

it('captures both observed decision tips at the first Save tick', () => {
  const { actions } = setup();
  const prior = actions.commit(actions.begin('read'));
  const sent = actions.getState().pending[0];
  if (!prior || !sent) throw new Error('Missing fixture decision');
  const sibling = '00000000-0000-4000-8000-000000000042';
  const { actions: second, view } = setup();
  const chooser = second.commit(second.begin('chooser'));
  second.reconcile(view, { ...empty, operations: { [prior]: sent.operation, [sibling]: sent.operation } });
  expect(second.chooserChange(chooser, 'to-read')).toBeDefined();
  expect(second.chooserClose(chooser)).toBe(chooser);
  const predecessors = [prior, sibling].sort();
  expect(second.getState().pending[0]?.operation).toMatchObject({ predecessor: predecessors[0], predecessors });
});

it('daily-undo restores the saved membership timestamp through list metadata', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: LockOptions, work: () => unknown) => work() } });
  try {
    const { view } = setup({ a: list('Samples') });
    const session = openFixtureLibrary(fixtureGit({}));
    writeStorage('local', 'scholar_list_meta_v1', {
      Samples: { created: at, at, added: { [card.paper]: day + 'T12:00:00.123Z' } },
    });
    const metadata = await openListMetadata(session, view.catalog);
    const actions = createDailyActions(metadata);
    actions.reconcile({ ...view, owner: { session, epoch: 1 } });
    const chooser = actions.commit(actions.begin('chooser'));
    const current = actions.getState().view;
    if (!current) throw new Error('Missing fixture view');
    const papers = view.catalog.papers.map(paper => paper.id === card.paper ? { ...paper, user_lists: 'Samples' } : paper);
    actions.reconcile({ ...current, catalog: { ...view.catalog, papers } });
    expect(actions.chooserChange(chooser, 'a')).toBeDefined();
    const id = actions.chooserClose(chooser);
    const saved = metadata.listMetadata('Samples', 'a');
    if (!id || !saved) throw new Error('Missing fixture membership');
    await metadata.updateListMetadata(saved, { added: { [card.paper]: null } });
    expect(await actions.undo(id)).toBe(true);
    expect(actions.getState().view?.catalog.papers[0]?.user_lists).toBe('Samples');
    expect(metadata.listMetadata('Samples', 'a')?.added).toEqual({ [card.paper]: at });
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([false, true])('retains a net-zero Save UUID with no Undo notice (list defined during chooser: %s)', defined => {
  const { actions } = setup();
  const chooser = actions.commit(actions.begin('chooser'));
  if (!chooser) throw new Error('Missing fixture chooser');
  const tick = actions.chooserChange(chooser, 'to-read');
  const { view } = actions.getState();
  if (!view) throw new Error('Missing fixture view');
  if (defined) actions.reconcile({ ...view, catalog: { ...view.catalog, lists: { reading: list('To read') } } });
  expect(tick?.undo()).toBe(true);
  expect(actions.chooserClose(chooser)).toBeUndefined();
  const operation = actions.getState().ledger.operations[chooser];
  expect(operation?.delta.lists).toMatchObject([{ before: false, after: false }]);
  expect(actions.getState()).toMatchObject({ sendable: [{ operationId: chooser, operation }] });
});

it('keeps the chooser live when a strength refresh makes its manifest card ineligible', () => {
  const { actions, view } = setup();
  const chooser = actions.commit(actions.begin('chooser'));
  const papers = view.catalog.papers.map(paper => paper.id === card.paper ? { ...paper, machine_strengths: 'Folding=touches' } : paper);
  actions.reconcile({ ...view, catalog: { ...view.catalog, papers } });
  expect(actions.chooserChange(chooser, 'to-read')).toBeDefined();
  expect(actions.chooserClose(chooser)).toBe(chooser);
  expect(actions.getState().view?.catalog.papers[0]?.user_lists).toBe('To read');
});

it('rejects a refresh that leaves no room for tick Undo and keeps the chooser usable', () => {
  const { actions } = setup();
  const chooser = actions.commit(actions.begin('chooser'));
  const tick = actions.chooserChange(chooser, 'to-read');
  const { ledger, view } = actions.getState();
  if (!view) throw new Error('Missing fixture view');
  const remote = { ...empty, operations: { [previousId]: previousRead } };
  const cap = 4 * 1024 * 1024;
  const room = cap - JSON.stringify({ ...ledger, operations: { ...ledger.operations, ...remote.operations } }).length;
  remote.undone = Array.from({ length: Math.floor((room + 1) / 39) },
    (_, i) => '00000000-0000-4000-9000-' + String(i).padStart(12, '0'));
  const lastBytes = room + 1 - remote.undone.length * 39;
  remote.operations[previousId] = { ...previousRead,
    card: { ...previousRead.card, interest: section.interest + 'x'.repeat(lastBytes) },
  };
  expect(JSON.stringify({ ...remote, operations: { ...ledger.operations, ...remote.operations } }).length).toBe(cap);
  expect(actions.reconcile(view, remote)).toBe(false);
  expect(actions.getState().ledger).toBe(ledger);
  expect(tick?.undo()).toBe(true);
  expect(actions.chooserClose(chooser)).toBeUndefined();
  expect(actions.getState().view?.catalog.papers[0]?.user_lists).toBe('');
});

it('daily-stale-action refuses ticks from a chooser after selection changes away and back', () => {
  const { actions, view } = setup();
  const chooser = actions.commit(actions.begin('chooser'));
  actions.reconcile({ ...view, selected: other });
  actions.reconcile(view);
  expect(actions.chooserChange(chooser, 'to-read')).toBeUndefined();
  expect(actions.chooserClose(chooser)).toBeUndefined();
  expect(actions.getState().pending).toEqual([]);
});

it('daily-merge unions UUIDs and retractions and refuses conflicting content atomically', () => {
  const { actions, view } = setup();
  const id = actions.commit(actions.begin('pass'));
  const local = actions.getState().pending[0];
  if (!id || !local) throw new Error('Missing fixture decision');
  const sibling = '00000000-0000-4000-8000-000000000042';
  const remote: DailyLedger = { schema: 1, operations: { [sibling]: local.operation }, undone: [sibling] };
  const current = actions.getState().view;
  if (!current) throw new Error('Missing fixture view');
  actions.reconcile(current, remote);
  const { ledger } = actions.getState();
  expect(ledger).toEqual({ schema: 1, operations: { [id]: local.operation, [sibling]: local.operation }, undone: [sibling] });
  expect(() => {
    actions.reconcile(view, { ...remote, operations: { [id]: { ...local.operation, kind: 'read' } } });
  }).toThrow('Conflicting Daily decision');
  expect(actions.getState().view).toEqual(current);
  expect(actions.getState().ledger).toEqual(ledger);
});

it('daily-undo preserves a concurrent decision on the same pool', async () => {
  const { actions } = setup();
  const first = actions.commit(actions.begin('pass'));
  const { pending: [sent], view } = actions.getState();
  if (!first || !sent || !view) throw new Error('Missing fixture decision');
  actions.acknowledge(sent);
  const sibling = '00000000-0000-4000-8000-000000000042';
  actions.reconcile(view, { ...empty, operations: { [sibling]: sent.operation } });
  expect(await actions.undo(first)).toBe(true);
  expect(actions.getState().ledger.undone).toEqual([first]);
  expect(actions.getState().view?.catalog.papers[0]?.is_passed).toBe('true');
  expect(actions.getState().pending.map(edit => edit.operationId)).toEqual([first]);
});

it.each([false, true])('daily-undo retracts the named decision before or after acknowledgement (%s)', async acknowledged => {
  const { actions } = setup();
  const id = actions.commit(actions.begin('read'));
  const sent = actions.getState().pending[0];
  if (!id || !sent) throw new Error('Missing fixture decision');
  if (acknowledged) actions.acknowledge(sent);
  expect(await actions.undo(id)).toBe(true);
  expect(await actions.undo(id)).toBe(false);
  expect(actions.getState().pending).toMatchObject([
    { operationId: id, operation: sent.operation, undo: true, restored: { fields: { is_read: '' }, lists: {} } },
  ]);
  expect(actions.getState().ledger.undone).toEqual([id]);
  expect(actions.getState().view?.catalog.papers[0]?.is_read).toBe('');
});

it.each([false, true])('daily-undo respects stable list identity after rename or deletion (%s)', async deleted => {
  const { actions, view } = setup({ a: list('Samples'), b: list('Later') });
  const chooser = actions.commit(actions.begin('chooser'));
  actions.chooserChange(chooser, 'a');
  const id = actions.chooserClose(chooser);
  if (!id) throw new Error('Missing fixture decision');
  const lists = { ...view.catalog.lists, a: { ...list('Renamed'), names: ['Samples', 'Renamed'], deleted } };
  const papers = view.catalog.papers.map(paper => paper.id === card.paper
    ? { ...paper, user_lists: 'Renamed|Later', user_notes: 'Fixture note', is_read: 'true' } : paper);
  actions.reconcile({ ...view, catalog: { ...view.catalog, lists, papers } });
  expect(await actions.undo(id)).toBe(true);
  expect(actions.getState().view?.catalog.papers[0]).toMatchObject({
    user_lists: deleted ? 'Renamed|Later' : 'Later', user_notes: 'Fixture note', is_read: 'true',
  });
  expect(actions.getState().pending[0]?.restored?.lists).toEqual({ a: false });
});

it('daily-off-manifest-undo keeps the open replacement and waits for the worker to offer the original', async () => {
  const { actions, view } = setup();
  const id = actions.commit(actions.begin('pass'));
  const decided = actions.getState().view;
  if (!id || !decided) throw new Error('Missing fixture decision');
  actions.reconcile(replacement(decided, other));
  expect(await actions.undo(id)).toBe(true);
  const { view: after, ledger } = actions.getState();
  if (!after) throw new Error('Missing fixture view');
  expect(after.selected).toEqual(other);
  expect(dailyRows(after.catalog, after.current, ledger, after.interest).available.map(row => row.paper)).toEqual([other.paper]);
  actions.reconcile({ ...view, catalog: after.catalog });
  expect(dailyRows(after.catalog, manifest, ledger, after.interest).available.map(row => row.paper))
    .toEqual([card.paper, other.paper]);
});

it.each([
  ['pass', { is_passed: 'true', hide_reason: '' }],
  ['read', { is_read: 'true' }],
  ['save', { user_lists: 'To read' }],
] as const)('daily-taste records %s in the ordinary paper fields', (kind, fields) => {
  const { actions } = setup();
  const press = actions.begin(kind === 'save' ? 'swipe' : kind);
  const id = actions.commit(press, kind === 'save' ? 'save' : undefined);
  expect(id).toBeTypeOf('string');
  expect(actions.getState().view?.catalog.papers[0]).toMatchObject(fields);
  const { ledger } = actions.getState();
  expect(readDailyLedger(JSON.stringify(ledger))).toEqual(ledger);
});
