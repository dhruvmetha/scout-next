import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCatalog } from '../../src/data/catalog';
import { fixtureGit } from '../../src/data/fixture-git';
import { openFixtureLibrary } from '../../src/data/library';
import { openListMetadata } from '../../src/data/list-metadata';
import { createPaperActions, writePaperEdit, type CapturedPaperEdit } from '../../src/data/paper-actions';
import { writePinned } from '../../src/data/pinned-write';

const metadata = 'id,title,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url\n';
const state = 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed\n';
const date = '2026-01-01T00:00:00.000Z';
const list = (name: string, deleted = false) => ({ name, names: [name], created: date, at: date, interest: null, deleted });
const lists = (a = list('A')) => JSON.stringify({ schema: 1, lists: { a, b: list('B') } });
const canonicalInterest = (name: string) => name === 'Old robots' ? 'Robots' : name;

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
  vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: LockOptions, work: () => unknown) => work() } });
});
afterEach(() => vi.unstubAllGlobals());

function setup(owner = '') {
  const git = fixtureGit({
    'papers_database.csv': metadata + 'one,First paper,,,,Robots=touches,,\ntwo,Second paper,,,,,,\nup-demo,Upload,,,,,,\n',
    'papers_state.csv': state + owner,
    'interests_database.csv': 'interest_name,status,aliases\nRobots,active,Old robots\n',
    'reading_lists.json': lists(),
  });
  const session = openFixtureLibrary(git);
  const queued: CapturedPaperEdit[] = [];
  const actions = createPaperActions(session, edit => { queued.push(edit); }, canonicalInterest);
  const scope = {};

  async function view(id = 'one') {
    const catalog = await loadCatalog(session);
    const paper = catalog.papers.find(row => row.id === id);
    if (!paper) throw new Error('Missing fixture paper');
    return { scope, paper, lists: catalog.lists, papers: catalog.papers };
  }

  async function flush() {
    const edit = queued.shift();
    if (!edit) throw new Error('No fixture edit queued');
    await writePaperEdit(session, edit, canonicalInterest);
  }

  async function compete(path: string, content: string) {
    await writePinned({
      target: { repo: 'example-owner/fixture-library', branch: 'main' }, signal: session.signal,
      message: 'Competing fixture edit', maxAttempts: 1, checkOwnership() {}, acknowledge() {},
      baseline: null, local: null,
      merge: () => Promise.resolve([{ path, content }]),
      confirms: () => Promise.resolve(false),
    }, session.request);
  }

  return { git, session, queued, actions, view, flush, compete };
}

describe('fixture paper actions', () => {
  it('passes the original paper and hands its captured edit to autosave', async () => {
    const { actions, view, queued, session, flush } = setup();
    const current = await view();
    const refreshed = { ...current, paper: { ...current.paper, title: 'Refreshed title' } };
    const id = actions.begin(current, { kind: 'pass' })?.commit(refreshed);
    expect(id).toBeTypeOf('string');
    expect(queued).toEqual([{
      operationId: id, paperId: 'one', baseline: { fields: { is_passed: '' } },
      change: { fields: { is_passed: 'true' } },
      target: { repo: 'example-owner/fixture-library', branch: 'main' }, signal: session.signal,
    }]);
    expect((await view()).paper.is_passed).toBe('');
    await flush();
    expect((await view()).paper.is_passed).toBe('true');
    expect((await view('two')).paper.is_passed).toBe('');
  });

  it.each([
    ['upload', 'up-demo', ''],
    ['hidden', 'one', 'one,,,,,,true,,,,,,\n'],
    ['starred', 'one', 'one,,true,,,,,,,,,,\n'],
    ['saved to To read', 'one', 'one,,,To read,,,,,,,,,\n'],
    ['in a personal list', 'one', 'one,,,A,,,,,,,,,\n'],
  ])('blocks a new Pass on a %s paper', async (_label, paperId, owner) => {
    const { actions, view, queued } = setup(owner);
    expect(actions.begin(await view(paperId), { kind: 'pass' })).toBeUndefined();
    expect(queued).toHaveLength(0);
  });

  it('restores a Passed paper even if it has since been saved', async () => {
    const { actions, view, flush } = setup('one,,,A,,,,,,,,,true\n');
    const current = await view();
    expect(actions.begin(current, { kind: 'pass' })?.commit(current)).toBeTypeOf('string');
    await flush();
    expect((await view()).paper).toMatchObject({ is_passed: '', user_lists: 'A' });
  });

  it.each([
    ['read', '', 'true'],
    ['unread', 'one,true,,,,,,,,,,,\n', 'false'],
  ])('marks a paper %s', async (_label, owner, value) => {
    const { actions, view, flush } = setup(owner);
    const current = await view();
    actions.begin(current, { kind: 'read' })?.commit(current);
    await flush();
    expect((await view()).paper.is_read).toBe(value);
  });

  it('lists-save-membership Undo A keeps the other client’s Save to B', async () => {
    const { actions, view, flush, compete } = setup();
    const first = await view();
    const id = actions.begin(first, { kind: 'save', listId: 'a' })?.commit(first);
    if (!id) throw new Error('Missing add operation');
    await flush();
    const second = await view();
    expect(second.paper.user_lists).toBe('A');
    await compete('papers_state.csv', state + 'one,,,A|B,,,,,,,,,\n');
    const after = await view();
    expect(after.paper.user_lists).toBe('A|B');
    expect(actions.undo(id, after)).toBe(true);
    await flush();
    expect((await view()).paper.user_lists).toBe('B');
  });

  it('lists-save-membership invalidates a receipt after observing a remove and re-add', async () => {
    const { actions, view, flush, compete } = setup();
    const first = await view();
    const id = actions.begin(first, { kind: 'save', listId: 'a' })?.commit(first);
    if (!id) throw new Error('Missing add operation');
    await flush();
    await compete('papers_state.csv', state);
    actions.observe(await view());
    await compete('papers_state.csv', state + 'one,,,A,,,,,,,,,\n');
    expect(actions.undo(id, await view())).toBe(false);
  });

  it('lists-save-membership Undo of a removal restores the first-add date', async () => {
    const { actions, view, flush, session } = setup('one,,,A,,,,,,,,,\n');
    const metadata = await openListMetadata(session, await loadCatalog(session));
    const list = metadata.listMetadata('A', 'a');
    if (!list) throw new Error('Missing list');
    await metadata.updateListMetadata(list, { added: { one: date } });
    const first = await view();
    const id = actions.begin(first, { kind: 'save', listId: 'a' })?.commit(first);
    if (!id) throw new Error('Missing removal operation');
    await flush();
    const removed = await openListMetadata(session, await loadCatalog(session));
    expect(removed.listMetadata('A', 'a')?.added).toEqual({});
    expect(actions.undo(id, await view())).toBe(true);
    await flush();
    const restored = await openListMetadata(session, await loadCatalog(session));
    expect(restored.listMetadata('A', 'a')?.added).toEqual({ one: date });
  });

  it('keeps the first-add date when Undo is queued before a removal flushes', async () => {
    const { actions, view, flush, session } = setup('one,,,A,,,,,,,,,\n');
    const metadata = await openListMetadata(session, await loadCatalog(session));
    const list = metadata.listMetadata('A', 'a');
    if (!list) throw new Error('Missing list');
    await metadata.updateListMetadata(list, { added: { one: date } });
    const first = await view();
    const id = actions.begin(first, { kind: 'save', listId: 'a' })?.commit(first);
    if (!id) throw new Error('Missing removal operation');
    const optimistic = { ...first.paper, user_lists: '' };
    expect(actions.undo(id, { ...first, paper: optimistic, papers: [optimistic] })).toBe(true);
    await flush();
    await flush();
    const restored = await openListMetadata(session, await loadCatalog(session));
    expect(restored.listMetadata('A', 'a')?.added).toEqual({ one: date });
  });

  it('toggles membership off in To read', async () => {
    const { actions, view, flush } = setup('one,,,To read,,,,,,,,,\n');
    const current = await view();
    actions.begin(current, { kind: 'save', listId: 'to-read' })?.commit(current);
    await flush();
    expect((await view()).paper.user_lists).toBe('');
  });

  it('refuses an Undo whose membership changed again before the write', async () => {
    const { actions, view, flush, compete, session } = setup('one,,,A,,,,,,,,,\n');
    const current = await view();
    const id = actions.begin(current, { kind: 'save', listId: 'a' })?.commit(current);
    if (!id) throw new Error('Missing remove operation');
    await flush();
    expect(actions.undo(id, await view())).toBe(true);
    await compete('papers_state.csv', state + 'one,,,A,,,,,,,,,\n');
    const head = await session.head();
    await expect(flush()).rejects.toThrow('Paper action is stale');
    expect(await session.head()).toBe(head);
  });

  it('creates a list with the captured paper and undoes only the membership', async () => {
    const { actions, view, queued, flush } = setup();
    const current = await view();
    const press = actions.begin(current, { kind: 'new-list', name: '  Reading group  ' });
    if (!press || !('commit' in press)) throw new Error('Missing list press');
    const id = press.commit(current);
    const listId = queued[0]?.listId;
    if (!id || !listId) throw new Error('Missing list creation');
    await flush();
    const created = await view();
    expect(listId).toMatch(/^list-[\da-f-]{36}$/);
    expect(created.lists[listId]?.name).toBe('Reading group');
    expect(created.paper.user_lists).toBe('Reading group');
    expect(actions.undo(id, created)).toBe(true);
    await flush();
    const after = await view();
    expect(after.lists[listId]?.deleted).toBe(false);
    expect(after.paper.user_lists).toBe('');
  });

  it.each([
    ['  ', 'empty'],
    ['New|List', 'pipe'],
    ['Starting set', 'machine-lane'],
    ['To read', 'reading-list'],
    ['  rEaDiNg LiSt  ', 'reading-list'],
    ['constructor', 'reserved'],
    ['A', 'already-exists'],
  ])('returns the Classic refusal for %j', async (name, reason) => {
    const { actions, view } = setup();
    expect(actions.begin(await view(), { kind: 'new-list', name })).toEqual({ reason });
  });

  it('reports an old definition name separately from an existing list', async () => {
    const { actions, view } = setup();
    const current = await view();
    const renamed = { ...current, lists: { a: { ...list('New A'), names: ['New A', 'A'] } } };
    expect(actions.begin(renamed, { kind: 'new-list', name: 'A' })).toEqual({ reason: 'formerly-used' });
  });

  it('recognizes a legacy list on another paper', async () => {
    const { actions, view } = setup('two,,,Legacy,,,,,,,,,\n');
    expect(actions.begin(await view(), { kind: 'new-list', name: 'Legacy' })).toEqual({ reason: 'already-exists' });
  });

  it.each([
    ['a name longer than 200 characters', 'a'.repeat(201)],
    ['a name containing NUL', 'New\0List'],
  ])('accepts %s at activation', async (_description, name) => {
    const { actions, view } = setup();
    expect(actions.begin(await view(), { kind: 'new-list', name })).toMatchObject({ state: 'live' });
  });

  it('rejects a conflicting legacy list created after activation', async () => {
    const { actions, view, flush, compete, session } = setup();
    const current = await view();
    const press = actions.begin(current, { kind: 'new-list', name: 'Legacy' });
    if (!press || !('commit' in press)) throw new Error('Missing list creation');
    press.commit(current);
    await compete('papers_state.csv', state + 'two,,,Legacy,,,,,,,,,\n');
    const head = await session.head();
    await expect(flush()).rejects.toThrow('List already exists');
    expect(await session.head()).toBe(head);
  });

  it('hides a paper with its reason and keeps its existing marks', async () => {
    const { actions, view, flush } = setup('one,true,,A,,,,,,,,,\n');
    const current = await view();
    actions.begin(current, { kind: 'hide', reason: 'Outside\n my field' })?.commit(current);
    await flush();
    expect((await view()).paper).toMatchObject({
      is_hidden: 'true', hide_reason: 'Outside my field', is_read: 'true', user_lists: 'A',
    });
  });

  it('restores a hidden paper without clearing its Pass', async () => {
    const { actions, view, flush } = setup('one,,,,,,true,,,,,Outside my field,true\n');
    const current = await view();
    actions.begin(current, { kind: 'restore' })?.commit(current);
    await flush();
    expect((await view()).paper).toMatchObject({ is_hidden: '', hide_reason: '', is_passed: 'true' });
  });

  it('attaches a reason to its Pass and undoes both with the Pass ID', async () => {
    const { actions, view, flush } = setup();
    const current = await view();
    const id = actions.begin(current, { kind: 'pass' })?.commit(current);
    if (!id) throw new Error('Missing Pass operation');
    await flush();
    const passed = await view();
    expect(actions.begin(passed, { kind: 'reason', operationId: id, reason: 'Outside my field' })?.commit(passed)).toBe(id);
    await flush();
    const hidden = await view();
    expect(hidden.paper).toMatchObject({ is_passed: 'true', is_hidden: 'true', hide_reason: 'Outside my field' });
    expect(actions.undo(id, hidden)).toBe(true);
    await flush();
    expect((await view()).paper).toMatchObject({ is_passed: '', is_hidden: '', hide_reason: '' });
  });

  it('writes only the chosen owner strength and leaves the machine strength intact', async () => {
    const { actions, view, flush } = setup('one,,,,,,,,Old robots=partly|Vision=about,,,,\n');
    const current = await view();
    actions.begin(current, { kind: 'strength', interest: 'Robots', strength: 'about' })?.commit(current);
    await flush();
    expect((await view()).paper).toMatchObject({ match_strengths: 'Robots=about|Vision=about', machine_strengths: 'Robots=touches' });
  });

  it('undoes a strength choice to the previous owner value stored under an alias', async () => {
    const { actions, view, flush } = setup('one,,,,,,,,Old robots=partly,,,,\n');
    const current = await view();
    const id = actions.begin(current, { kind: 'strength', interest: 'Robots', strength: 'about' })?.commit(current);
    if (!id) throw new Error('Missing strength operation');
    await flush();
    expect(actions.undo(id, await view())).toBe(true);
    await flush();
    expect((await view()).paper.match_strengths).toBe('Robots=partly');
  });

  it('keeps a held press cancelled after its original state returns', async () => {
    const { actions, view, queued } = setup();
    const current = await view();
    const press = actions.begin(current, { kind: 'read' });
    expect(press?.state).toBe('live');
    press?.reconcile({ ...current, paper: { ...current.paper, is_read: 'true' } });
    press?.reconcile(current);
    expect(press?.state).toBe('cancelled');
    expect(press?.commit(current)).toBeUndefined();
    expect(queued).toHaveLength(0);
  });

  it('cancels when the active paper or picker opening changes during the press', async () => {
    const { actions, view, queued } = setup();
    const current = await view();
    const action = { kind: 'save', listId: 'a' } as const;
    expect(actions.begin(current, action)?.commit(await view('two'))).toBeUndefined();
    expect(actions.begin(current, action)?.commit({ ...current, scope: {} })).toBeUndefined();
    expect(queued).toHaveLength(0);
  });

  it('rejects a queued choice when its destination is removed before the pinned write', async () => {
    const { actions, view, flush, session, compete } = setup();
    const current = await view();
    const press = actions.begin(current, { kind: 'save', listId: 'a' });
    const removed = { ...current, lists: { ...current.lists, a: list('A', true) } };
    expect(actions.begin(current, { kind: 'save', listId: 'a' })?.commit(removed)).toBeUndefined();
    expect(press?.commit(current)).toBeTypeOf('string');
    await compete('reading_lists.json', lists(list('A', true)));
    const afterRemoval = await session.head();
    await expect(flush()).rejects.toThrow('Paper action is stale');
    expect(await session.head()).toBe(afterRemoval);
    expect((await view()).paper.user_lists).toBe('');
  });

  it('rejects queued and held actions from a replaced fixture session', async () => {
    const { actions, view, queued, git } = setup();
    const current = await view();
    const held = actions.begin(current, { kind: 'save', listId: 'a' });
    actions.begin(current, { kind: 'read' })?.commit(current);
    const edit = queued[0];
    if (!edit) throw new Error('Missing queued edit');
    const replacement = openFixtureLibrary(git);
    const head = await replacement.head();
    expect(held?.commit(current)).toBeUndefined();
    await expect(writePaperEdit(replacement, edit, canonicalInterest)).rejects.toThrow('Fixture session changed');
    expect(await replacement.head()).toBe(head);
  });

  it('uses the captured fixture session even when it has no notes command', async () => {
    const { actions, view, session, flush } = setup();
    Object.defineProperty(session, 'flushNotes', { value: undefined });
    const current = await view();
    expect(actions.begin(current, { kind: 'pass' })?.commit(current)).toBeTypeOf('string');
    await flush();
    expect((await view()).paper.is_passed).toBe('true');
  });
});
