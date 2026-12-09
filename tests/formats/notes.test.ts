import { afterEach, expect, test, vi } from 'vitest';
import {
  encodePaperNotes,
  indexCounts,
  mergeNotesIndex,
  mergePaperNotes,
  readNotesIndex,
  readPaperNotes,
} from '../../src/data/formats/notes';

const early = '2001-02-03T00:00:00.000Z';
const late = '2001-02-04T00:00:00.000Z';
const paper = { v: 1, id: 'example-paper-amber', entries: [], annos: [], ink: [], deleted: {}, pdf: null };
const name = 'example-paper-amber.json';
const uploadId = 'up-0123456789ab';
const index = { v: 1, papers: {} };
const highlight = {
  id: 'a1', kind: 'hl', page: 1, quote: 'An invented passage', rects: [[0.1, 0.2, 0.3, 0.04]], color: 'orange',
};
const stroke = { id: 'k1', color: '#abc', w: 0.006, pts: [[0.1, 0.2]] };
const hand = { h: 0.42, strokes: [stroke] };
const entry = { id: 'n1', text: 'Test the fold.', created: early, updated: early };

afterEach(() => vi.useRealTimers());

test('reads compatible paper notes and preserves optional fields', () => {
  const sample = {
    ...paper, entries: [{ id: 'n1', text: '', hand }],
    annos: [{ ...highlight, kind: 'future-kind', color: '' }],
    ink: [{ ...stroke, page: 1 }], pdf: { fp: null }, extension: { kept: true },
  };
  expect(readPaperNotes(name, sample)).toEqual(sample);
});

test.each([
  ['mismatched identity', { id: 'another-paper' }],
  ['reused item id across groups', { entries: [entry], annos: [{ ...highlight, id: 'n1' }] }],
  ['unsafe tombstone id', { deleted: { constructor: early } }],
  ['reserved item id', { entries: [{ ...entry, id: 'panel' }] }],
  ['nonpositive rectangle width', { annos: [{ ...highlight, rects: [[0, 0, 0, 1]] }] }],
  ['unsafe ink page', { ink: [{ ...stroke, page: 2 ** 53 }] }],
  ['malformed handwriting point', { entries: [{ ...entry, hand: { ...hand, strokes: [{ ...stroke, pts: [[0, 'x']] }] } }] }],
  ['duplicate handwriting stroke id', { annos: [{ ...highlight, hand: { ...hand, strokes: [stroke, stroke] } }] }],
] as const)('rejects paper notes with %s', (_rule, fields) => {
  expect(() => readPaperNotes(name, { ...paper, ...fields })).toThrow();
});

test.each([undefined, early])('normalizes legacy text with notesUpdated set to %s', (notesUpdated) => {
  vi.useFakeTimers();
  vi.setSystemTime(early);
  const legacy = { v: 1, id: paper.id, notes: ' Test the fold. ', notesUpdated, annos: [], deleted: {} };
  expect(readPaperNotes(name, legacy)).toEqual({
    v: 1, id: paper.id, entries: [{ id: 'nciqkdmo0', text: legacy.notes, created: early, updated: early }],
    annos: [], ink: [], deleted: {},
  });
  expect(legacy.notes).toBe(' Test the fold. ');
});

test('rejects an annotation that collides with the normalized legacy entry', () => {
  const legacy = {
    ...paper, notes: 'Old draft', notesUpdated: early, annos: [{ ...highlight, id: 'nciqkdmo0' }],
  };
  expect(() => readPaperNotes(name, legacy)).toThrow();
});

test('merges note items by clock, keeps first ties and sorts entries by creation', () => {
  const remote = readPaperNotes(name, {
    ...paper, entries: [{ ...entry, id: 'n2', created: late }, entry],
    annos: [highlight], ink: [{ ...stroke, page: 1 }], pdf: { fp: 'example' },
  });
  const local = readPaperNotes(name, {
    ...paper, entries: [{ ...entry, text: 'Equal clock' }, { ...entry, id: 'n2', text: 'Newer edit', updated: late, created: late }],
    annos: [{ ...highlight, note: 'Later comment', updated: late }],
    ink: [{ ...stroke, page: 2 }], extension: true,
  });
  expect(mergePaperNotes(remote, local)).toMatchObject({
    entries: [entry, { ...entry, id: 'n2', text: 'Newer edit', updated: late, created: late }],
    annos: [{ ...highlight, note: 'Later comment', updated: late }],
    ink: [{ ...stroke, page: 1 }], pdf: { fp: 'example' }, extension: true,
  });
});

test('uses the second tombstone for matching keys and removes equal-clock items', () => {
  const remote = readPaperNotes(name, {
    ...paper, entries: [{ ...entry, updated: late }], annos: [{ ...highlight, updated: early }],
    ink: [{ ...stroke, page: 1, updated: early }], deleted: { a1: early, n1: late },
  });
  const local = readPaperNotes(name, { ...paper, deleted: { n1: early, k1: late } });
  const merged = mergePaperNotes(remote, local);
  expect(merged.deleted).toEqual({ a1: early, n1: early, k1: late });
  expect(indexCounts(merged)).toEqual({ h: 0, c: 0, g: 1, d: 0 });
});

test('rejects a merge that would produce duplicate ids across item groups', () => {
  const remote = readPaperNotes(name, { ...paper, entries: [entry] });
  const local = readPaperNotes(name, { ...paper, annos: [{ ...highlight, id: entry.id }] });
  expect(() => mergePaperNotes(remote, local)).toThrow('Duplicate paper note item id');
});

test('routes paper upload copies and folder definitions through the shared merges', () => {
  const folder = { name: 'Check folds', names: ['Check folds'], history: [], order: 1, at: late };
  const brief = { v: 1, at: late, headline: 'Fold test' };
  const similar = { v: 1, state: 'done', attempts: 1, at: early, papers: [] };
  const remote = readPaperNotes(uploadId + '.json', {
    ...paper, id: uploadId, uploadReview: { done: true, doneAt: late },
    uploadBrief: { ...brief, at: early }, uploadSimilar: similar,
    reviewFolders: { 'folder-example': folder },
  });
  const local = readPaperNotes(uploadId + '.json', {
    ...paper, id: uploadId, uploadReview: { done: false, doneAt: early, read: true, readAt: late },
    uploadBrief: brief, uploadSimilar: { v: 1, state: 'failed', attempts: 2, at: late },
    reviewFolders: { 'folder-example': { ...folder, at: early } },
  });
  expect(mergePaperNotes(remote, local)).toMatchObject({
    uploadReview: { done: true, doneAt: late, read: true, readAt: late },
    uploadBrief: brief, uploadSimilar: similar, reviewFolders: { 'folder-example': folder },
  });
});

test('an upload removal strips all three fallback copies', () => {
  const upload = { ...paper, id: uploadId };
  const remote = readPaperNotes(uploadId + '.json', {
    ...upload, uploadReview: { done: true },
    uploadBrief: { v: 1, at: late, headline: 'Fold test' },
    uploadSimilar: { v: 1, state: 'done', attempts: 1, at: early, papers: [] },
  });
  expect(mergePaperNotes(remote, readPaperNotes(uploadId + '.json', upload), true)).toEqual(upload);
});

test('reads sparse index entries, including zero counts and color names', () => {
  const sample = { v: 1, papers: { [paper.id]: { h: 0 } }, colors: { orange: 'Check later' }, colorsUpdated: early };
  expect(readNotesIndex(sample)).toEqual(sample);
});

test.each([
  ['negative count', { papers: { [paper.id]: { c: -1 } } }],
  ['unsafe color name', { colors: { constructor: 'Label' } }],
  ['invalid reading position', { reading: { [paper.id]: { pos: 0 } } }],
  ['malformed list clock', { lists: { ['__proto__']: { at: 1 } } }],
  ['malformed upload row', { uploads: { [uploadId]: { deleted: 'yes' } } }],
  ['malformed folder history', { reviewFolders: { 'folder-example': { name: 'Test', names: [], history: [null], order: 1 } } }],
] as const)('rejects an index with %s', (_rule, fields) => {
  expect(() => readNotesIndex({ ...index, ...fields })).toThrow();
});

test('index clocks keep zero counts, first ties and reading positions independently', () => {
  const remote = readNotesIndex({
    ...index, papers: { [paper.id]: { h: 0, updated: late }, tied: { c: 1, updated: early } },
    colors: { orange: 'Check later' }, colorsUpdated: late,
    reading: { [paper.id]: { pos: 1, at: early }, tied: { pos: 3, at: early } },
  });
  const local = readNotesIndex({
    ...index, papers: { [paper.id]: { h: 2, updated: early }, tied: { c: 2, updated: early } },
    colors: { blue: 'Another label' }, colorsUpdated: late,
    reading: { [paper.id]: { pos: 2, at: late }, tied: { pos: 4, at: early } },
  });
  expect(mergeNotesIndex(remote, local)).toMatchObject({
    papers: remote.papers, colors: remote.colors, colorsUpdated: late,
    reading: { [paper.id]: { pos: 2, at: late }, tied: { pos: 3, at: early } },
  });
  expect(mergeNotesIndex({ ...remote, colorsUpdated: early }, local).colors).toEqual({ blue: 'Another label' });
});

test('preserves own list names and legacy-compatible interest choices', () => {
  const remote = readNotesIndex({
    ...index,
    lists: { Folds: { at: early, interest: 'Paper', interests: ['Paper', 'Robots'] } },
  });
  const local = readNotesIndex({
    ...index,
    lists: {
      ['__proto__']: { at: late, interest: 'Paper', interests: ['Paper', 'Robots'], added: { [paper.id]: early }, notFor: ['other-paper'] },
      Folds: { at: late, interest: 'Robots' },
    },
  });
  const lists = mergeNotesIndex(remote, local).lists ?? {};
  expect(Object.hasOwn(lists, '__proto__')).toBe(true);
  expect(lists).toEqual({
    ['__proto__']: { at: late, interest: 'Paper', interests: ['Paper', 'Robots'], added: { [paper.id]: early }, notFor: ['other-paper'] },
    Folds: { at: late, interest: 'Robots', interests: ['Robots'] },
  });
});

test('keeps shared upload and folder merge results in the index', () => {
  const removed = { deleted: true, updated: early };
  const folder = { name: 'Check folds', names: ['Check folds'], history: [], order: 1, deleted: true };
  const remote = readNotesIndex({
    ...index, uploads: { [uploadId]: removed }, reviewFolders: { 'folder-example': folder },
  });
  const local = readNotesIndex({
    ...index, uploads: { [uploadId]: { title: 'Stale title', updated: late } },
    reviewFolders: { 'folder-example': { ...folder, deleted: false } },
  });
  expect(mergeNotesIndex(remote, local)).toMatchObject({
    uploads: { [uploadId]: removed }, reviewFolders: { 'folder-example': folder },
  });
});

type VaultCodec = {
  encryptJson(key: CryptoKey, value: unknown): Promise<unknown>;
  decryptJson(key: CryptoKey, value: unknown): Promise<unknown>;
};

// Exercise the real codec once Task 5 is present.
const vault = import.meta.glob<VaultCodec>('/src/data/vault.ts', { eager: true })['/src/data/vault.ts'] ?? {
  async encryptJson(key: CryptoKey, value: unknown) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value)));
    return { v: 1, iv: Buffer.from(iv).toString('base64'), ct: Buffer.from(ct).toString('base64'), updated: early };
  },
  async decryptJson(key: CryptoKey, value: { iv: string; ct: string }): Promise<unknown> {
    const raw = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: Buffer.from(value.iv, 'base64') }, key, Buffer.from(value.ct, 'base64'),
    );
    return JSON.parse(new TextDecoder().decode(raw));
  },
};

test('round-trips paper notes and color names through the vault envelope', async () => {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const typed = { ...highlight, id: 'a2', note: 'A typed comment' };
  const written = { ...highlight, id: 'a3', kind: 'note', note: '', hand };
  const unmarked = { ...highlight, id: 'a4', kind: 'ref' };
  const sample = { ...paper, entries: [entry], annos: [highlight, typed, written, unmarked], ink: [{ ...stroke, page: 1 }] };
  const parsed = readPaperNotes(name, sample);
  const wire = encodePaperNotes(parsed);
  const envelope = await vault.encryptJson(key, wire);
  const plain = await vault.decryptJson(key, envelope);
  expect(plain).toEqual({ ...sample, annos: [highlight, typed, { ...written, note: '\u2060' }, unmarked] });
  expect(JSON.stringify(envelope)).not.toMatch(/invented passage|typed comment|Test the fold/);
  expect(parsed.annos[2]?.note).toBe('');
  const decoded = readPaperNotes(name, plain);
  expect(decoded).toEqual(sample);
  expect(indexCounts(decoded)).toEqual({ h: 2, c: 2, g: 1, d: 1 });

  const labels = readNotesIndex({ ...index, colors: { orange: 'Read the appendix' }, colorsUpdated: late });
  const encrypted = await vault.encryptJson(key, labels);
  expect(JSON.stringify(encrypted)).not.toContain('Read the appendix');
  expect(readNotesIndex(await vault.decryptJson(key, encrypted))).toEqual(labels);
});
