import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { loadCatalog } from '../../src/data/catalog';
import { fixtureGit } from '../../src/data/fixture-git';
import { resolveListName } from '../../src/data/formats/lists';
import { openFixtureLibrary } from '../../src/data/library';
import { createListActions } from '../../src/data/list-actions';
import { openListMetadata } from '../../src/data/list-metadata';
import { listMemberIds } from '../../src/data/list-order';
import { fixtureTarget } from '../../src/data/library';
import { writePinned } from '../../src/data/pinned-write';
import { readStorage } from '../../src/platform/storage';

const date = '2001-02-03T00:00:00.000Z';
const metadataHeader = 'id,title,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url,venue\n';
const state = 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed\n';
const definition = (name: string) => ({ name, names: [name], created: date, at: date, interest: null, deleted: false });
const row = (id: string, lists: string, hidden = '', notes = '') => [id, '', '', lists, notes, '', hidden, '', '', '', '', '', ''].join(',') + '\n';

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
  vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: LockOptions, work: () => unknown) => work() } });
});
afterEach(() => vi.unstubAllGlobals());

function setup(owner = '') {
  const papers = metadataHeader + 'one,First,,,,Kites=about,,,CoRL 2026\nhidden,Second,,,,,,,CoRL 2026\ngone,Third,,,,,,,ICRA 2026\nlater,Fourth,,,,,,,CoRL 2026\n';
  const withoutGone = papers.replace('gone,Third,,,,,,,ICRA 2026\n', '');
  const git = fixtureGit({
    'papers_database.csv': papers,
    'papers_state.csv': state + owner,
    'interests_database.csv': 'interest_name,status,aliases\nKites,confirmed,\n',
    'reading_lists.json': JSON.stringify({ schema: 1, lists: { a: definition('A'), b: definition('B'), reading: definition('To read') } }),
  });
  let beforeCommit: (() => Promise<void>) | undefined;
  let unreadableAfterCommit = false;
  let failNextRead = false;
  const session = openFixtureLibrary(async (url, init) => {
    if (init?.method === 'PATCH' && beforeCommit) {
      const advance = beforeCommit;
      beforeCommit = undefined;
      await advance();
    }
    if (failNextRead && url.includes('/git/ref/heads/')) {
      failNextRead = false;
      return new Response(null, { status: 503 });
    }
    const response = await git(url, init);
    if (unreadableAfterCommit && init?.method === 'PATCH' && response.ok) {
      unreadableAfterCommit = false;
      failNextRead = true;
    }
    return response;
  });
  const actions = createListActions(session, name => name);
  const catalog = () => loadCatalog(session);
  const replace = (files: Record<string, string>) => writePinned({
    target: fixtureTarget, signal: session.signal, message: 'Fixture edit', maxAttempts: 1,
    baseline: null, local: null, checkOwnership() {}, acknowledge() {},
    merge: () => Promise.resolve(Object.entries(files).map(([path, content]) => ({ path, content }))),
    confirms: () => Promise.resolve(false),
  }, git);
  async function begin(action: Parameters<typeof actions.begin>[1]) {
    const prepared = await actions.begin(await catalog(), action);
    if (!prepared || 'reason' in prepared) throw new Error('Missing list operation');
    return prepared;
  }
  async function apply(action: Parameters<typeof actions.begin>[1]) {
    const prepared = await begin(action);
    expect(await prepared.commit()).toBe(prepared.operationId);
    return prepared;
  }
  return {
    actions, catalog, session, begin, apply, replace, withoutGone, papers,
    failReadAfterCommit() { unreadableAfterCommit = true; },
    removeBeforeCommit() {
      beforeCommit = () => replace({
        'papers_database.csv': withoutGone,
        'papers_state.csv': state + owner + row('later', 'Starting set', '', 'worker kept'),
      });
    },
    async members(name: string) {
      return (await catalog()).papers.filter(paper => paper.user_lists?.split('|').includes(name)).map(paper => paper.id);
    },
  };
}

test.each(['existing', 'new'] as const)('lists-copy uses all captured members and undoes only owned memberships in a %s list', async (kind) => {
  const fixture = setup(row('one', 'A|B') + row('hidden', 'A', 'true') + row('gone', 'A'));
  const full = await fixture.catalog();
  expect(listMemberIds(full, 'A', 'new', { venueIds: ['CoRL'], interestIds: [], year: { mode: 'any' } }, {})).toEqual(['one']);
  const copy = await fixture.begin({
    kind: 'copy', sourceId: 'a', to: kind === 'existing' ? { listId: 'b' } : { name: 'C' },
  });
  fixture.removeBeforeCommit();
  expect(await copy.commit()).toBe(copy.operationId);
  const name = kind === 'existing' ? 'B' : 'C';
  expect(await fixture.members(name)).toEqual(['one', 'hidden']);
  await fixture.replace({ 'papers_state.csv': state + row('one', 'A|B' + (kind === 'new' ? '|C' : ''))
    + row('hidden', 'A', 'true') + row('later', 'Starting set', '', 'worker kept') });
  fixture.actions.observe(await fixture.catalog());
  await fixture.replace({ 'papers_state.csv': state + row('one', 'A|B' + (kind === 'new' ? '|C' : ''))
    + row('hidden', 'A|' + name, 'true') + row('later', 'Starting set|' + name, '', 'worker kept') });
  await fixture.actions.undo(copy.operationId);
  expect(await fixture.members(name)).toEqual(kind === 'existing' ? ['one', 'hidden', 'later'] : ['hidden', 'later']);
  const after = await fixture.catalog();
  expect(after.lists[copy.listId]?.deleted).toBe(false);
  expect(after.papers.find(paper => paper.id === 'later')).toMatchObject({ user_lists: 'Starting set|' + name, user_notes: 'worker kept' });
});

test('lists-copy retries the date update without replaying an acknowledged membership write', async () => {
  const fixture = setup(row('one', 'A'));
  const copy = await fixture.begin({ kind: 'copy', sourceId: 'a', to: { listId: 'b' } });
  fixture.failReadAfterCommit();
  await expect(copy.commit()).rejects.toThrow('503');
  expect(await fixture.members('B')).toEqual(['one']);
  const head = await fixture.session.head();
  expect(await copy.commit()).toBe(copy.operationId);
  expect(await fixture.session.head()).toBe(head);
  const metadata = await openListMetadata(fixture.session, await fixture.catalog());
  expect(metadata.listMetadata('B', 'b')?.added.one).toBeTypeOf('string');
  expect(await fixture.actions.undo(copy.operationId)).toBe(true);
});

test('lists-copy never targets a replacement that inherited the destination name', async () => {
  const fixture = setup(row('one', 'A'));
  const copy = await fixture.begin({ kind: 'copy', sourceId: 'a', to: { listId: 'b' } });
  const deletion = await fixture.apply({ kind: 'delete', listId: 'b' });
  expect(await fixture.actions.undo(deletion.operationId)).toBe(true);
  expect(await copy.commit()).toBeUndefined();
  expect(await fixture.members('B')).toEqual([]);
});

test('lists-create cancels an unsent create without reserving its name', async () => {
  const fixture = setup();
  const first = await fixture.begin({ kind: 'create', name: 'Empty' });
  const head = await fixture.session.head();
  expect(await fixture.actions.undo(first.operationId)).toBe(true);
  expect(await first.commit()).toBeUndefined();
  expect(await fixture.session.head()).toBe(head);
  const second = await fixture.apply({ kind: 'create', name: 'Empty' });
  expect(second.listId).toMatch(/^list-[\da-f-]{36}$/);
  expect(await fixture.actions.undo(second.operationId)).toBe(true);
  expect((await fixture.catalog()).lists[second.listId]).toMatchObject({ name: 'Empty', deleted: true });
});

test('lists-rename keeps its ID, members and committed names when Undo returns to an owned name', async () => {
  const fixture = setup(row('one', 'A|Random picks') + row('hidden', 'A|B', 'true'));
  const rename = await fixture.apply({ kind: 'rename', listId: 'a', name: 'C' });
  expect(await fixture.members('C')).toEqual(['one', 'hidden']);
  expect(await fixture.actions.begin(await fixture.catalog(), { kind: 'create', name: 'A' })).toEqual({ reason: 'formerly-used' });
  const renamed = await openListMetadata(fixture.session, await fixture.catalog());
  const current = renamed.listMetadata('C', 'a');
  if (!current) throw new Error('Missing renamed list');
  await renamed.updateListMetadata(current, { added: { hidden: date } });
  expect(await fixture.actions.undo(rename.operationId)).toBe(true);
  const after = await fixture.catalog();
  expect(after.lists.a).toMatchObject({ name: 'A', names: ['A', 'C'] });
  expect(after.papers.find(paper => paper.id === 'one')?.user_lists?.split('|')).toEqual(expect.arrayContaining(['A', 'Random picks']));
  expect(await fixture.members('A')).toEqual(['one', 'hidden']);
  const metadata = await openListMetadata(fixture.session, after);
  expect(metadata.listMetadata('A', 'a')?.added).toEqual({ hidden: date });
});

test('lists-delete restores surviving papers and dates to a new ID without reviving the request destination', async () => {
  const fixture = setup(row('one', 'A|B') + row('hidden', 'A', 'true') + row('gone', 'A'));
  const metadata = await openListMetadata(fixture.session, await fixture.catalog());
  const list = metadata.listMetadata('A', 'a');
  if (!list) throw new Error('Missing list');
  await metadata.updateListMetadata(list, { added: { one: date, hidden: date, gone: date } });
  const rename = await fixture.apply({ kind: 'rename', listId: 'a', name: 'C' });
  const deletion = await fixture.apply({ kind: 'delete', listId: 'a' });
  await fixture.replace({ 'papers_database.csv': fixture.withoutGone });
  expect(await fixture.actions.undo(deletion.operationId)).toBe(true);
  expect(await fixture.actions.undo(rename.operationId)).toBe(false);
  const after = await fixture.catalog();
  const restored = Object.entries(after.lists).find(([, list]) => list.restores === 'a');
  expect(restored?.[0]).toMatch(/^list-[\da-f-]{36}$/);
  expect(after.lists.a?.deleted).toBe(true);
  expect(resolveListName(after.lists, 'A', 'a')).toBeNull();
  expect(await fixture.members('C')).toEqual(['one', 'hidden']);
  const reopened = await openListMetadata(fixture.session, after);
  expect(reopened.listMetadata('C', restored?.[0])?.added).toEqual({ one: date, hidden: date });
});

test('lists-interest Undo leaves a later rename intact', async () => {
  const fixture = setup();
  const choice = await fixture.apply({ kind: 'set-interests', listId: 'a', interests: ['Kites', 'Gliders'] });
  expect((await fixture.catalog()).lists.a).toMatchObject({ interest: 'Kites', interests: ['Kites', 'Gliders'] });
  await fixture.apply({ kind: 'rename', listId: 'a', name: 'Flight' });
  expect(await fixture.actions.undo(choice.operationId)).toBe(true);
  expect((await fixture.catalog()).lists.a).toMatchObject({ name: 'Flight', interest: null });
});

test('lists-suggestions undoes Not for this list by stable ID', async () => {
  const fixture = setup();
  const dismissal = await fixture.apply({ kind: 'dismiss-suggestion', listId: 'a', paperId: 'one' });
  const first = await openListMetadata(fixture.session, await fixture.catalog());
  expect(first.listMetadata('A', 'a')?.notFor).toEqual(['one']);
  await fixture.apply({ kind: 'rename', listId: 'a', name: 'C' });
  expect(await fixture.actions.undo(dismissal.operationId)).toBe(true);
  const after = await openListMetadata(fixture.session, await fixture.catalog());
  expect(after.listMetadata('C', 'a')?.notFor).toEqual([]);
});

test('an acknowledged Copy stops owning a member even while its date update is pending', async () => {
  const fixture = setup(row('one', 'A'));
  const copy = await fixture.begin({ kind: 'copy', sourceId: 'a', to: { listId: 'b' } });
  fixture.failReadAfterCommit();
  await expect(copy.commit()).rejects.toThrow('503');
  await fixture.replace({ 'papers_state.csv': state + row('one', 'A') });
  fixture.actions.observe(await fixture.catalog());
  await fixture.replace({ 'papers_state.csv': state + row('one', 'A|B') });
  expect(await copy.commit()).toBe(copy.operationId);
  expect(await fixture.actions.undo(copy.operationId)).toBe(false);
  expect(await fixture.members('B')).toEqual(['one']);
});

test('a Rename retry keeps dates and dismissals recorded under the new name', async () => {
  const fixture = setup(row('one', 'A') + row('later', 'A'));
  const metadata = await openListMetadata(fixture.session, await fixture.catalog());
  const old = metadata.listMetadata('A', 'a');
  if (!old) throw new Error('Missing original list');
  await metadata.updateListMetadata(old, { added: { one: date }, notFor: new Map([['hidden', true]]) });
  const rename = await fixture.begin({ kind: 'rename', listId: 'a', name: 'C' });
  fixture.failReadAfterCommit();
  await expect(rename.commit()).rejects.toThrow('503');
  const next = await openListMetadata(fixture.session, await fixture.catalog());
  const current = next.listMetadata('C', 'a');
  if (!current) throw new Error('Missing renamed list');
  const later = '2002-02-03T00:00:00.000Z';
  await next.updateListMetadata(current, { added: { later }, notFor: new Map([['hidden', false], ['gone', true]]) });
  expect(await rename.commit()).toBe(rename.operationId);
  const reopened = await openListMetadata(fixture.session, await fixture.catalog());
  expect(reopened.listMetadata('C', 'a')).toMatchObject({ added: { one: date, later }, notFor: ['gone'] });
});

test('Delete strips orphan memberships so a returning paper cannot join the restored list', async () => {
  const fixture = setup(row('gone', 'A|B', '', 'keep'));
  await fixture.replace({ 'papers_database.csv': fixture.withoutGone });
  const deletion = await fixture.apply({ kind: 'delete', listId: 'a' });
  expect(await fixture.actions.undo(deletion.operationId)).toBe(true);
  await fixture.replace({ 'papers_database.csv': fixture.papers });
  expect((await fixture.catalog()).papers.find(paper => paper.id === 'gone')).toMatchObject({ user_lists: 'B', user_notes: 'keep' });
});

test.each(['rename', 'delete'] as const)('Reading list rejects %s through its stored ID', async kind => {
  const fixture = setup();
  expect(await fixture.actions.begin(await fixture.catalog(), kind === 'rename'
    ? { kind, listId: 'reading', name: 'C' } : { kind, listId: 'reading' })).toBeUndefined();
});

test('Reading list writes and undoes interests through its built-in ID', async () => {
  const fixture = setup();
  const choice = await fixture.apply({ kind: 'set-interests', listId: 'to-read', interests: ['Kites'] });
  expect((await fixture.catalog()).lists.reading?.interest).toBe('Kites');
  expect(await fixture.actions.undo(choice.operationId)).toBe(true);
  expect((await fixture.catalog()).lists.reading?.interest).toBeNull();
});

test.each(['rename', 'delete', 'copy'] as const)('a legacy membership supports %s after stable ID adoption', async kind => {
  const fixture = setup(row('one', 'Legacy'));
  const operation = await fixture.apply(kind === 'rename' ? { kind, listId: 'Legacy', name: 'C' }
    : kind === 'delete' ? { kind, listId: 'Legacy' } : { kind, sourceId: 'Legacy', to: { listId: 'b' } });
  const after = await fixture.catalog();
  const adopted = Object.keys(after.lists).find(id => after.lists[id]?.names.includes('Legacy'));
  expect(adopted).toMatch(/^list-[\da-f-]{36}$/);
  expect(after.papers.find(paper => paper.id === 'one')?.user_lists).toBe(kind === 'rename' ? 'C' : kind === 'delete' ? '' : 'Legacy|B');
  expect(await fixture.actions.undo(operation.operationId)).toBe(true);
});

test('Bring back restores a deletion from this device after reopening list commands', async () => {
  const fixture = setup(row('one', 'A'));
  await fixture.apply({ kind: 'delete', listId: 'a' });
  expect(readStorage('local', 'scholar_list_meta_v1')).toMatchObject({ A: { deleted: true, restore: { ids: ['one'], definition: 'a' } } });
  const commands = createListActions(fixture.session, name => name);
  const action = { kind: 'restore' as const, name: 'A' };
  const restore = await commands.begin(await fixture.catalog(), action);
  if (!restore || 'reason' in restore) throw new Error('Missing restore operation');
  expect(await restore.commit()).toBe(restore.operationId);
  expect((await fixture.catalog()).lists[restore.listId]?.restores).toBe('a');
  expect(await fixture.members('A')).toEqual(['one']);
});

test.each(['is_read', 'is_passed'] as const)('a pending dismissal refuses a suggestion whose %s flag changed', async field => {
  const fixture = setup();
  const dismissal = await fixture.begin({ kind: 'dismiss-suggestion', listId: 'a', paperId: 'one' });
  const cells = row('one', '').trimEnd().split(',');
  cells[state.trimEnd().split(',').indexOf(field)] = 'true';
  await fixture.replace({ 'papers_state.csv': state + cells.join(',') + '\n' });
  expect(await dismissal.commit()).toBeUndefined();
  const metadata = await openListMetadata(fixture.session, await fixture.catalog());
  expect(metadata.listMetadata('A', 'a')?.notFor).toEqual([]);
});
