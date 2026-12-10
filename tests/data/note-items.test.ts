import { expect, test } from 'vitest';
import type { PaperNotes } from '../../src/data/formats/notes';
import { citationChoices, noteItems } from '../../src/data/note-items';

const paper: PaperNotes = { v: 1, id: 'example-paper', entries: [], annos: [], ink: [], deleted: {} };
const passage = {
  id: 'passage', kind: 'hl', page: 1, quote: 'A folding joint', rects: [[0.1, 0.1, 0.3, 0.04]], color: 'green',
} satisfies PaperNotes['annos'][number];
const filters = { colors: new Set<string>(), comments: false, notes: false, q: '' };
const early = '2001-02-03T00:00:00Z';
const late = '2001-02-04T00:00:00Z';

test('Page puts free notes first, then uses page, first rectangle, creation time and saved order', () => {
  const notes: PaperNotes = {
    ...paper,
    entries: [{ id: 'free-new', text: '', created: late }, { id: 'free-old', text: '', created: early }],
    annos: [
      { ...passage, id: 'next-page', page: 2 },
      { ...passage, id: 'lower', rects: [[0, 0.2, 0.3, 0.04], [0, 0, 0.3, 0.04]] },
      { ...passage, id: 'right', rects: [[0.2, 0.1, 0.3, 0.04]] },
      { ...passage, id: 'newer', created: late },
      { ...passage, id: 'tie-z', created: early },
      { ...passage, id: 'tie-a', created: early },
    ],
  };
  expect(noteItems(notes, 'page', filters, null).ids).toEqual([
    'free-old', 'free-new', 'tie-z', 'tie-a', 'newer', 'right', 'lower', 'next-page',
  ]);
});

test('Recent orders by creation time and keeps saved order on ties', () => {
  const notes = {
    ...paper,
    entries: [{ id: 'undated', text: '', updated: late }],
    annos: [
      { ...passage, id: 'tie-z', page: 3, created: early },
      { ...passage, id: 'tie-a', created: early },
      { ...passage, id: 'newest', page: 2, created: late },
    ],
  };
  expect(noteItems(notes, 'recent', filters, null).ids).toEqual(['newest', 'tie-z', 'tie-a', 'undated']);
});

test('Notes includes writing-only comments and omits reference anchors and empty comments', () => {
  const notes = {
    ...paper,
    annos: [
      { ...passage, id: 'reference', kind: 'ref' },
      { ...passage, id: 'empty', kind: 'note', note: '  ' },
      { ...passage, id: 'written', kind: 'note', hand: { h: 1, strokes: [{ id: 'stroke', color: '#000', w: 1, pts: [] }] } },
    ],
  };
  expect(noteItems(notes, 'page', filters, null).ids).toEqual(['written']);
});

test.each([
  [2, false, false],
  [3, true, false],
  [5, true, false],
  [6, true, true],
])('gates the order and filter controls at %i items', (count, showOrder, showFilters) => {
  const entries = Array.from({ length: count }, (_, i) => ({ id: `note-${String(i)}`, text: 'A fold' }));
  expect(noteItems({ ...paper, entries }, 'page', filters, null)).toMatchObject({ showOrder, showFilters });
});

test('offers available and selected filters in palette order and treats legacy yellow as orange', () => {
  const notes = {
    ...paper,
    annos: [passage, { ...passage, id: 'legacy', color: 'yellow' }],
  };
  const selected = { ...filters, colors: new Set(['purple', 'orange']), comments: true };
  expect(noteItems(notes, 'page', selected, null)).toEqual({
    ids: ['legacy'], showOrder: false, showFilters: true,
    choices: { colors: ['orange', 'green', 'purple'], comments: true, notes: false },
  });
});

test('keeps text search and existing choices available while filtering a short list', () => {
  const notes = { ...paper, entries: [{ id: 'free', text: 'A fold' }], annos: [passage] };
  expect(noteItems(notes, 'page', { ...filters, q: 'missing' }, null)).toEqual({
    ids: [], showOrder: false, showFilters: true,
    choices: { colors: ['green'], comments: false, notes: true },
  });
});

test('searches free notes, quotes and comments case-insensitively within the selected types', () => {
  const notes = {
    ...paper,
    entries: [{ id: 'free', text: 'JOINT angle' }],
    annos: [
      passage,
      { ...passage, id: 'comment', kind: 'note', quote: 'A fold', note: 'Check the joint.' },
      { ...passage, id: 'wrong-type', color: 'blue' },
      { ...passage, id: 'wrong-text', quote: 'A spring' },
    ],
  };
  const selected = { comments: true, notes: true, colors: new Set(['green']), q: 'jOiNt' };
  expect(noteItems(notes, 'page', selected, null).ids).toEqual(['free', 'passage', 'comment']);
});

test.each([['notes', 'free'], ['comments', 'comment']] as const)('filters by %s alone', (type, id) => {
  const notes = {
    ...paper,
    entries: [{ id: 'free', text: 'A fold' }],
    annos: [{ ...passage, id: 'comment', kind: 'note', note: 'A fold' }],
  };
  expect(noteItems(notes, 'page', { ...filters, [type]: true }, null).ids).toEqual([id]);
});

test.each(['passage', 'a:passage'])('keeps the active edit %s visible across both filters', editingId => {
  const selected = { ...filters, notes: true, q: 'missing' };
  expect(noteItems({ ...paper, annos: [passage] }, 'page', selected, editingId).ids).toEqual(['passage']);
});

test('citation choices exclude refs, keep same-page saved order and cap results at twelve', () => {
  const annos = [
    { ...passage, id: 'last-page', page: 2 },
    { ...passage, id: 'reference', kind: 'ref' },
    ...Array.from({ length: 12 }, (_, i): PaperNotes['annos'][number] => ({
      ...passage, id: `passage-${String(i)}`, rects: [[0.1, (12 - i) / 20, 0.3, 0.04]],
    })),
  ];
  expect(citationChoices({ ...paper, annos }, '').map(choice => choice.id)).toEqual([
    'passage-0', 'passage-1', 'passage-2', 'passage-3', 'passage-4', 'passage-5',
    'passage-6', 'passage-7', 'passage-8', 'passage-9', 'passage-10', 'passage-11',
  ]);
  expect(annos[0]?.id).toBe('last-page');
});

test('citation search matches quotes and comments before applying the limit, within one paper', () => {
  const other = { ...paper, id: 'other-paper', annos: [{ ...passage, id: 'other-passage' }] };
  const notes = {
    ...paper,
    annos: [
      { ...passage, id: 'comment', page: 2, kind: 'note', quote: 'A fold', note: 'Test a JOINT' },
      { ...passage, id: 'reference', kind: 'ref' },
      ...Array.from({ length: 12 }, (_, i) => ({ ...passage, id: `nonmatch-${String(i)}`, quote: 'A fold' })),
      passage,
    ],
  };
  expect(citationChoices(other, 'Joint').map(choice => choice.id)).toEqual(['other-passage']);
  expect(citationChoices(notes, 'Joint').map(choice => choice.id)).toEqual(['passage', 'comment']);
});

test('citation search accepts 40 characters and rejects 41 with the same matching quote', () => {
  const query = 'a'.repeat(40);
  const quote = `${query}b`;
  const notes = { ...paper, annos: [{ ...passage, quote }] };
  expect(citationChoices(notes, query).map(choice => choice.id)).toEqual(['passage']);
  expect(citationChoices(notes, quote)).toEqual([]);
});

test.each([']', '\n'])('citation search rejects %j inside a matching query', character => {
  const quote = `a${character}b`;
  expect(citationChoices({ ...paper, annos: [{ ...passage, quote }] }, quote)).toEqual([]);
});

test('citation choices assign highlight colors and the comment role', () => {
  const { color, ...uncolored } = passage;
  const notes = {
    ...paper,
    annos: [
      { ...uncolored, color },
      { ...uncolored, id: 'missing' },
      { ...passage, id: 'unknown', color: 'future-color' },
      { ...passage, id: 'legacy', color: 'yellow' },
      { ...passage, id: 'comment', kind: 'note', note: 'A fold' },
    ],
  };
  expect(citationChoices(notes, '').map(({ id, color }) => [id, color])).toEqual([
    ['passage', 'green'], ['missing', 'orange'], ['unknown', 'orange'], ['legacy', 'orange'], ['comment', 'note-line'],
  ]);
});
