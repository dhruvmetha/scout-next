import { expect, test } from 'vitest';
import { loadCatalog } from '../../src/data/catalog';
import { filterLoad, filterState } from '../../src/data/filters';
import { fixtureGit } from '../../src/data/fixture-git';
import { createInterestActions } from '../../src/data/interest-actions';
import { openFixtureLibrary } from '../../src/data/library';
import { writePinned } from '../../src/data/pinned-write';
import { scoreParts, strengthView } from '../../src/data/ranking';

const path = 'interests_database.csv';
const header = 'interest_name,category,relevance_mapping,status,related_to,discovered_from,date_added,date_updated,notes,aliases,worker\n';
const folding = 'Folding,method,probably,confirmed,,,2001-02-02,2001-02-03,Owner note,Creasing,original\n';
const suggestion = 'Cutting,method,definitely,suggested,,,,,,,\n';
const worker = 'Templates,method,probably,suggested,,,,,,,new row\n';

async function setup(csv = header + folding) {
  const git = fixtureGit({
    [path]: csv,
    'papers_database.csv': 'id,title,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url\n'
      + 'one,Paper models,,,,Creasing=about,,\ntwo,Cut patterns,,,,Cutting=about,,\n',
    'papers_state.csv': 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed\n',
    'reading_lists.json': JSON.stringify({ schema: 1, lists: { reading: {
      name: 'Models', names: ['Models'], created: '2001-02-02', at: '2001-02-02', interest: 'Creasing', deleted: false,
    } } }),
  });
  const target = { repo: 'example-owner/fixture-library', branch: 'main' };
  let afterRead: (() => Promise<void>) | undefined;
  const reads: (string | null)[] = [];
  const session = openFixtureLibrary(async (url, init) => {
    const response = await git(url, init);
    const request = new URL(url);
    if (request.pathname.endsWith('/contents/' + path) && afterRead) {
      const compete = afterRead;
      afterRead = undefined;
      reads.push(request.searchParams.get('ref'));
      await compete();
    }
    return response;
  });

  async function compete(content: string) {
    await writePinned({
      target, signal: session.signal, message: 'Competing fixture edit', maxAttempts: 1,
      baseline: null, local: null, checkOwnership() {}, acknowledge() {},
      merge: () => Promise.resolve([{ path, content }]), confirms: () => Promise.resolve(false),
    }, git);
    return session.head();
  }

  return {
    catalog: await loadCatalog(session), actions: createInterestActions(session), compete, session,
    afterNextRead: (hook: () => Promise<void>) => {
      afterRead = hook;
      return reads;
    },
    reload: () => loadCatalog(session),
  };
}

test('people-interest-add writes a manual confirmed row and projects its paper matches', async () => {
  const { actions, catalog, reload } = await setup(header);
  const added = actions.capture(catalog, {
    kind: 'add', name: ' Creasing ', category: 'method', relevance_mapping: 'definitely', notes: 'Folded models',
  });
  expect(added?.catalog.interests).toMatchObject([{
    interest_name: 'Creasing', category: 'method', status: 'confirmed', relevance_mapping: 'definitely',
    notes: 'Folded models',
  }]);
  if (!added) throw new Error('Missing add');
  expect(added.catalog.interests[0]?.discovered_from).toMatch(/^manual: \d{4}-\d{2}-\d{2}$/);
  const [paper] = added.catalog.papers;
  if (!paper) throw new Error('Missing paper');
  expect(scoreParts(paper, added.catalog).score).toBe(3);
  await actions.save(added.operation);
  const saved = await reload();
  expect(saved.interests).toMatchObject(added.catalog.interests);
  expect(saved.interests[0]?.worker).toBe('');
});

test('people-interest-edit changes the level and re-scores matching papers', async () => {
  const { actions, catalog, reload } = await setup();
  const edit = actions.capture(catalog, { kind: 'edit', name: 'Folding', fields: { relevance_mapping: 'definitely' } });
  if (!edit) throw new Error('Missing level edit');
  const [paper] = edit.catalog.papers;
  if (!paper) throw new Error('Missing paper');
  expect(scoreParts(paper, edit.catalog).score).toBe(3);
  await actions.save(edit.operation);
  expect((await reload()).interests[0]?.relevance_mapping).toBe('definitely');
});

test('people-interest-edit saves notes and resolves an edited related name through its alias', async () => {
  const { actions, catalog, reload } = await setup(header + folding + 'Templates,method,mildly,confirmed,,,,,,Cutting,\n');
  const edit = actions.capture(catalog, { kind: 'edit', name: 'Folding', fields: { notes: 'Revised', related_to: ' Cutting' } });
  if (!edit) throw new Error('Missing notes edit');
  await actions.save(edit.operation);
  expect((await reload()).interests[0]).toMatchObject({ notes: 'Revised', related_to: ' Templates' });
});

test.each(['Origami', 'FOLDING'])('people-interest-edit renames to %s and keeps matches and selected interests', async name => {
  const { actions, catalog, reload } = await setup(header + folding + 'Templates,method,mildly,confirmed,Folding,,,,,,\n');
  const edit = actions.capture(catalog, { kind: 'edit', name: 'creasing', fields: { interest_name: name } });
  if (!edit) throw new Error('Missing rename');
  const preferences = filterLoad();
  preferences.foryou = { ...preferences.foryou, interestIds: ['Folding'] };
  await actions.save(edit.operation);
  const saved = await reload();
  for (const projection of [edit.catalog, saved]) {
    const [paper] = projection.papers;
    if (!paper) throw new Error('Missing paper');
    expect(strengthView(paper, projection).matches).toEqual([name]);
    expect(filterState('foryou', preferences, projection).interestIds).toEqual([name]);
    expect(filterState('list', preferences, projection, 'Models').interestIds).toEqual([name]);
    expect(projection.interests[1]?.related_to).toBe(name);
  }
});

test('people-interest-edit refuses a rename of a saved schema 1 row', async () => {
  const { actions, catalog } = await setup('interest_name,status\nFolding,confirmed\n');
  expect(() => actions.capture(catalog, { kind: 'edit', name: 'Folding', fields: { interest_name: 'Origami' } }))
    .toThrow('The directory cannot keep old interest names.');
});

test('people-interest-add rejects a case-insensitive collision with an alias', async () => {
  const { actions, catalog } = await setup();
  expect(() => actions.capture(catalog, { kind: 'add', name: 'cREASING', category: 'method', relevance_mapping: 'probably' }))
    .toThrow('The interest name "cREASING" is already in use.');
});

test.each([
  { kind: 'approve', level: 'definitely', status: 'confirmed', id: 'people-interest-approve' },
  { kind: 'dismiss', level: 'probably', status: 'rejected', id: 'people-interest-dismiss' },
] as const)('$id handles an actionable $level suggestion as $status', async ({ kind, level, status }) => {
  const { actions, catalog, reload } = await setup(header + suggestion.replace('definitely', level));
  const change = actions.capture(catalog, { kind, name: 'Cutting' });
  if (!change) throw new Error('Missing suggestion action');
  expect(change.actionableSuggestionCount).toBe(0);
  expect(change.catalog.interests[0]?.status).toBe(status);
  await actions.save(change.operation);
  const undo = actions.undo(await reload(), change.operation.operationId);
  if (!undo?.operation) throw new Error('Missing Undo');
  expect(undo.actionableSuggestionCount).toBe(1);
  await actions.save(undo.operation);
  expect((await reload()).interests[0]?.status).toBe('suggested');
});

test.each(['approve', 'dismiss'] as const)('%s refuses a Peripheral suggestion', async kind => {
  const { actions, catalog } = await setup(header + suggestion.replace('definitely', 'mildly'));
  expect(actions.capture(catalog, { kind, name: 'Cutting' })).toBeUndefined();
});

test.each([
  { kind: 'remove', before: 'confirmed', after: 'rejected', id: 'people-interest-remove' },
  { kind: 'restore', before: 'rejected', after: 'confirmed', id: 'people-interest-restore' },
] as const)('$id changes $before to $after', async ({ kind, before, after }) => {
  const { actions, catalog, reload } = await setup(header + folding.replace('confirmed', before));
  const change = actions.capture(catalog, { kind, name: 'Folding' });
  if (!change) throw new Error('Missing status action');
  await actions.save(change.operation);
  const saved = await reload();
  expect(saved.interests[0]?.status).toBe(after);
  const undo = actions.undo(saved, change.operation.operationId);
  if (!undo?.operation) throw new Error('Missing status Undo');
  await actions.save(undo.operation);
  expect((await reload()).interests[0]).toMatchObject({ status: before, date_updated: '2001-02-03' });
});

test('people-interest-dot and confirmed ranking use the approval projection', async () => {
  const { actions, catalog } = await setup(header + suggestion);
  const [, paper] = catalog.papers;
  if (!paper) throw new Error('Missing paper');
  expect(scoreParts(paper, catalog).score).toBe(0);
  const change = actions.capture(catalog, { kind: 'approve', name: 'Cutting' });
  if (!change) throw new Error('Missing approval');
  expect(change.actionableSuggestionCount).toBe(0);
  expect(scoreParts(paper, change.catalog).score).toBe(3);
});

test('a concurrent rename retries on the worker head and Undo keeps the remote name, aliases and columns', async () => {
  const { actions, catalog, reload, afterNextRead, compete } = await setup();
  const change = actions.capture(catalog, { kind: 'edit', name: 'Folding', fields: { interest_name: 'Origami' } });
  if (!change) throw new Error('Missing rename');
  const competing = folding.replace('Folding', 'Paper folds').replace('Creasing', 'Creasing|Folding|Remote alias')
    .replace('original', 'worker value');
  const reads = afterNextRead(async () => { await compete(header + competing + worker); });
  await actions.save(change.operation);
  expect(reads).toEqual([catalog.head]);
  const saved = await reload();
  expect(saved.interests).toMatchObject([
    { interest_name: 'Origami', aliases: 'Creasing|Folding|Remote alias|Paper folds', worker: 'worker value' },
    { interest_name: 'Templates', status: 'suggested', worker: 'new row' },
  ]);
  const undo = actions.undo(saved, change.operation.operationId);
  if (!undo?.operation) throw new Error('Missing rename Undo');
  const current = saved.interests[0];
  if (!current) throw new Error('Missing renamed row');
  await compete(header + competing.replace('Paper folds', 'Origami')
    .replace('Remote alias', 'Remote alias|Paper folds|Later alias')
    .replace('2001-02-03', current.date_updated ?? '').replace('Owner note', 'Later note') + worker);
  await actions.save(undo.operation);
  expect((await reload()).interests[0]).toMatchObject({
    interest_name: 'Paper folds', aliases: 'Creasing|Folding|Remote alias|Later alias|Origami',
    notes: 'Later note', date_updated: '2001-02-03', worker: 'worker value',
  });
});

test.each(['same field', 'date only'])('Undo checks the write boundary after supersession of the %s', async superseded => {
  const { actions, catalog, reload, compete, session } = await setup();
  const change = actions.capture(catalog, { kind: 'edit', name: 'Folding', fields: { notes: 'Local revision' } });
  if (!change) throw new Error('Missing edit');
  await actions.save(change.operation);
  const saved = await reload();
  const undo = actions.undo(saved, change.operation.operationId);
  if (!undo?.operation) throw new Error('Missing edit Undo');
  const notes = superseded === 'same field' ? 'Other revision' : 'Local revision';
  const date = superseded === 'same field' ? saved.interests[0]?.date_updated ?? '' : '2001-02-04';
  const competingHead = await compete(header + folding.replace('Owner note', notes).replace('2001-02-03', date));
  await actions.save(undo.operation);
  expect(await session.head()).toBe(competingHead);
  expect((await reload()).interests[0]).toMatchObject({ notes, date_updated: date });
});

test.each(['unchanged', 'enriched'])('Undo of a manual add handles an %s row', async condition => {
  const { actions, catalog, reload, compete, session } = await setup();
  const added = actions.capture(catalog, { kind: 'add', name: 'Origami', category: 'method', relevance_mapping: 'probably' });
  if (!added) throw new Error('Missing add');
  await actions.save(added.operation);
  const saved = await reload();
  const undo = actions.undo(saved, added.operation.operationId);
  if (!undo?.operation) throw new Error('Missing add Undo');
  if (condition === 'enriched') {
    const content = (await session.readAt(saved.head, path))?.text;
    if (!content) throw new Error('Missing fixture directory');
    await compete(content.replace(/,\r\n$/, ',indexed\r\n'));
  }
  await actions.save(undo.operation);
  expect((await reload()).interests.map(row => row.interest_name)).toEqual(condition === 'enriched'
    ? ['Folding', 'Origami'] : ['Folding']);
});

test('a second removal on the same day supersedes the first Undo handle', async () => {
  const { actions, catalog, reload } = await setup();
  const first = actions.capture(catalog, { kind: 'remove', name: 'Folding' });
  if (!first) throw new Error('Missing first removal');
  await actions.save(first.operation);
  const restore = actions.capture(await reload(), { kind: 'restore', name: 'Folding' });
  if (!restore) throw new Error('Missing restoration');
  await actions.save(restore.operation);
  const second = actions.capture(await reload(), { kind: 'remove', name: 'Folding' });
  if (!second) throw new Error('Missing second removal');
  await actions.save(second.operation);
  const removed = await reload();
  expect(actions.undo(removed, first.operation.operationId)).toBeUndefined();
  const undo = actions.undo(removed, second.operation.operationId);
  if (!undo?.operation) throw new Error('Missing second removal inverse');
  await actions.save(undo.operation);
  expect((await reload()).interests[0]?.status).toBe('confirmed');
});

test('Undo at capture cancels a pending removal without writing it', async () => {
  const { actions, catalog, reload, session } = await setup();
  const change = actions.capture(catalog, { kind: 'remove', name: 'Folding' });
  if (!change) throw new Error('Missing removal');
  const undo = actions.undo(change.catalog, change.operation.operationId);
  expect(undo?.catalog.interests[0]?.status).toBe('confirmed');
  await actions.save(change.operation);
  expect(await session.head()).toBe(catalog.head);
  expect((await reload()).interests[0]?.status).toBe('confirmed');
});

test('Undo during a save uses the baseline from the acknowledged write', async () => {
  const { actions, catalog, reload, compete, afterNextRead } = await setup();
  const change = actions.capture(catalog, { kind: 'remove', name: 'Folding' });
  if (!change) throw new Error('Missing removal');
  await compete(header + folding.replace('2001-02-03', '2001-02-04'));
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  afterNextRead(async () => {
    entered.resolve(undefined);
    await release.promise;
  });
  const saving = actions.save(change.operation);
  await entered.promise;
  const undo = actions.undo(change.catalog, change.operation.operationId);
  release.resolve(undefined);
  if (!undo?.operation) throw new Error('Missing in-flight inverse');
  await Promise.all([saving, actions.save(undo.operation)]);
  expect((await reload()).interests[0]).toMatchObject({ status: 'confirmed', date_updated: '2001-02-04' });
});

test('saving a captured Undo refuses a newer local removal', async () => {
  const { actions, catalog, reload, session } = await setup();
  const change = actions.capture(catalog, { kind: 'remove', name: 'Folding' });
  if (!change) throw new Error('Missing removal');
  await actions.save(change.operation);
  const removed = await reload();
  const undo = actions.undo(removed, change.operation.operationId);
  if (!undo?.operation) throw new Error('Missing inverse');
  const later = actions.capture(undo.catalog, { kind: 'remove', name: 'Folding' });
  if (!later) throw new Error('Missing later removal');
  await actions.save(undo.operation);
  expect(await session.head()).toBe(removed.head);
  await actions.save(later.operation);
  expect((await reload()).interests[0]?.status).toBe('rejected');
});

test('an already confirmed suggestion acknowledges approval without owning the other writer’s change', async () => {
  const { actions, catalog, reload, compete, session } = await setup(header + suggestion);
  const change = actions.capture(catalog, { kind: 'approve', name: 'Cutting' });
  if (!change) throw new Error('Missing approval');
  const head = await compete(header + suggestion.replace('suggested', 'confirmed'));
  expect(await actions.save(change.operation)).toMatchObject({ actionableSuggestionCount: 0 });
  expect(await session.head()).toBe(head);
  expect(actions.undo(await reload(), change.operation.operationId)).toBeUndefined();
});

test('the approval acknowledgement includes the worker suggestion and retains a newer local edit', async () => {
  const { actions, catalog, reload, compete, afterNextRead } = await setup(header + suggestion);
  const approval = actions.capture(catalog, { kind: 'approve', name: 'Cutting' });
  if (!approval) throw new Error('Missing approval');
  afterNextRead(async () => { await compete(header + suggestion + worker); });
  const saving = actions.save(approval.operation);
  const edit = actions.capture(approval.catalog, { kind: 'edit', name: 'Cutting', fields: { notes: 'Keep drafting' } });
  if (!edit) throw new Error('Missing notes edit');
  const acknowledged = await saving;
  expect(acknowledged).toMatchObject({
    rows: [{ interest_name: 'Cutting', status: 'confirmed', notes: '' }, { interest_name: 'Templates', status: 'suggested' }],
    interests: [{ interest_name: 'Cutting', notes: 'Keep drafting' }, { interest_name: 'Templates', status: 'suggested' }],
    actionableSuggestionCount: 1,
  });
  expect((await reload()).interests[0]?.notes).toBe('');
  await actions.save(edit.operation);
  expect((await reload()).interests[0]?.notes).toBe('Keep drafting');
});

const referring = 'Templates,method,mildly,confirmed,Folding,,,2001-02-03,,,\n';

test('rename replaces the reference in fresh related names and keeps an appended name', async () => {
  const { actions, catalog, reload, compete } = await setup(header + folding + referring);
  const change = actions.capture(catalog, { kind: 'edit', name: 'Folding', fields: { interest_name: 'Origami' } });
  if (!change) throw new Error('Missing rename');
  await compete(header + folding + referring.replace('Folding', '"Folding, Cutting"'));
  await actions.save(change.operation);
  expect((await reload()).interests[1]?.related_to).toBe('Origami, Cutting');
});

test('Undo resolves restored related names through the latest aliases', async () => {
  const { actions, catalog, reload, compete } = await setup(header + folding + referring);
  const change = actions.capture(catalog, { kind: 'edit', name: 'Templates', fields: { related_to: 'Cutting' } });
  if (!change) throw new Error('Missing related-name edit');
  await actions.save(change.operation);
  const saved = await reload();
  const date = saved.interests[1]?.date_updated ?? '';
  await compete(header + folding.replace('Folding', 'Origami').replace('Creasing', 'Creasing|Folding')
    + referring.replace('Folding', 'Cutting').replace('2001-02-03', date));
  const undo = actions.undo(await reload(), change.operation.operationId);
  if (!undo?.operation) throw new Error('Missing related-name inverse');
  await actions.save(undo.operation);
  expect((await reload()).interests[1]?.related_to).toBe('Origami');
});

test('Undo of rename keeps a referring row’s later dated notes edit', async () => {
  const { actions, catalog, reload, compete, session } = await setup(header + folding + referring);
  const change = actions.capture(catalog, { kind: 'edit', name: 'Folding', fields: { interest_name: 'Origami' } });
  if (!change) throw new Error('Missing rename');
  await actions.save(change.operation);
  const saved = await reload();
  const file = await session.readAt(saved.head, path);
  if (!file?.text) throw new Error('Missing interests file');
  await compete(file.text.replace('Origami,,,2001-02-03,,,', 'Origami,,,2001-02-04,New note,,'));
  const undo = actions.undo(await reload(), change.operation.operationId);
  if (!undo?.operation) throw new Error('Missing rename inverse');
  await actions.save(undo.operation);
  expect((await reload()).interests[1]).toMatchObject({
    related_to: 'Folding', date_updated: '2001-02-04', notes: 'New note',
  });
});

test('renaming a pending schema 1 add writes only its final name', async () => {
  const { actions, catalog, reload } = await setup('interest_name,status\nFolding,confirmed\n');
  const add = actions.capture(catalog, { kind: 'add', name: 'Draft', category: 'method', relevance_mapping: 'probably' });
  if (!add) throw new Error('Missing add');
  const rename = actions.capture(add.catalog, { kind: 'edit', name: 'Draft', fields: { interest_name: 'Origami' } });
  if (!rename) throw new Error('Missing draft rename');
  await actions.save(add.operation);
  expect((await reload()).interests.map(row => row.interest_name)).not.toContain('Draft');
  await actions.save(rename.operation);
  expect((await reload()).interests).toEqual([
    { interest_name: 'Folding', status: 'confirmed' }, { interest_name: 'Origami', status: 'confirmed' },
  ]);
});
