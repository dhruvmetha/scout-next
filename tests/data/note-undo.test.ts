import { expect, test } from 'vitest';
import { readPaperNotes } from '../../src/data/formats/notes';
import { mergePendingNoteUndo, noteRevision } from '../../src/data/notes-sync';

const original = '2001-02-03T00:00:00.000Z';
const newer = '2001-02-03T00:00:01.000Z';
const inverse = '2001-02-03T00:00:02.000Z';
const item = { id: 'note', text: 'Original', created: original, updated: original };
const notes = (entries: object[], deleted = {}) => readPaperNotes('example-a.json', {
  v: 1, id: 'example-a', entries, annos: [], ink: [], deleted,
});

test.each([
  ['edit', notes([{ ...item, text: 'Other device', updated: newer }])],
  ['edit with the same clock', notes([{ ...item, text: 'Other device' }])],
  ['delete', notes([], { note: newer })],
])('a newer remote %s survives the pending Undo and keeps unrelated local work', async (_kind, remote) => {
  const other = { ...item, id: 'other', updated: inverse };
  const mine = notes([other], { note: inverse });
  const guard = { note: { owner: await noteRevision(notes([item]), 'note'), inverse } };

  const merged = await mergePendingNoteUndo(remote, mine, guard);
  expect(merged.entries).toEqual([...remote.entries, other]);
  expect(merged.deleted).toEqual(remote.deleted);
});

test('publishes an inverse that still owns the item', async () => {
  const remote = notes([item]);
  const mine = notes([], { note: inverse });

  expect(await mergePendingNoteUndo(remote, mine, {
    note: { owner: await noteRevision(remote, 'note'), inverse },
  })).toMatchObject({ entries: [], deleted: { note: inverse } });
});

test('restoring a note clears the owned remote tombstone', async () => {
  const remote = notes([], { note: newer });
  const mine = notes([{ ...item, updated: inverse }]);
  const guards = { note: { owner: await noteRevision(remote, 'note'), inverse, restore: true as const } };

  const merged = await mergePendingNoteUndo(remote, mine, guards);
  expect(merged.entries).toEqual(mine.entries);
  expect(merged.deleted).toEqual({});
});
