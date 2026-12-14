import { expect, test } from 'vitest';
import {
  mergeReviewFolders, mergeUploadBrief, mergeUploadReview, mergeUploads, mergeUploadState,
  similarMerge, validateReviewFolderRecord, validateUploadState,
} from '../../src/data/formats/upload-state';

const upload = 'up-0123456789ab';
const id = 'upload-state-up-0123456789ab';
const filename = id + '.json';
const first = '2001-02-03T00:00:00Z';
const second = '2001-02-04T00:00:00Z';
const third = '2001-02-05T00:00:00Z';
const record = { v: 1, id, upload } as const;
const brief = { v: 1, at: first, headline: 'A paper fold', summary: 'It holds.', authors: 'A. Example', abstract: '', title: 'Folds' };
const answer = {
  schema: 1, paper: upload, recipe: 'brief-v1', model: '', effort: '', instructions_sha256: '', answered_at: first, title: 'Folds',
  source: { url: 'https://example.test/fold.pdf', sha256: '0'.repeat(64), bytes: 1, pages_total: 1, pages_supplied: 1, chars: 1, truncated: false },
  answers: Array.from({ length: 10 }, (_, i) => ({ n: i + 1, key: String(i), label: 'Fold?', answer: 'Yes.' })),
};
const folder = { name: 'Alpha', names: ['Alpha'], history: [], created: first, at: first, order: 1, deleted: false };
const folders = {
  v: 1, id: 'up-review-folders-v1', entries: [], annos: [], deleted: {}, pdf: null,
  reviewFolders: { 'folder-example': folder },
};
const uploadState = { ...record, state: { review: { done: true, doneAt: first } } };

test.each([
  ['upload-state-up-0123456789aB.json', uploadState],
  [filename, { ...uploadState, id: upload }],
  [filename, { ...uploadState, upload: 'up-aaaaaaaaaaaa' }],
  [filename, { ...uploadState, v: 2 }],
  [filename, { ...uploadState, removed: 'yesterday' }],
  [filename, { ...uploadState, state: [] }],
])('rejects a malformed upload record at %s', (name, value) => {
  expect(() => validateUploadState(name, value)).toThrow();
});

test.each([
  { review: { folderId: 'example' } },
  { brief: { ...brief, headline: 'x'.repeat(301) } },
  { similar: { state: 'done', attempts: 1.5 } },
  { similar: { state: 'done', papers: [{ paper_id: 0 }] } },
  { lists: { Sample: { on: true, at: first, listId: '' } } },
  { questions: { v: 1, at: first, data: { ...answer, paper: 'up-aaaaaaaaaaaa' } } },
  { invalid_feature: {} },
  { futureFeature: [] },
])('rejects an invalid feature %j', (state) => {
  expect(() => validateUploadState(filename, { ...record, state })).toThrow();
});

test('keeps supported and unknown features without rewriting their plaintext', () => {
  const value = { ...uploadState, state: {
    ...uploadState.state,
    brief,
    similar: { v: 1, state: 'done', at: first, attempts: 1, papers: [
      { paper_id: 101, title: 'Another fold', venue: '', year: '', url: null, closeness: 'Close', in_library: false, library_row_id: null },
    ] },
    lists: { ['__proto__']: { on: true, at: first, listId: 'list-example' } },
    questions: { v: 1, at: first, data: answer },
    futureFeature: { detail: ['made up'], at: first },
  } };
  expect(JSON.stringify(validateUploadState(filename, value))).toBe(JSON.stringify(value));
});

test('rejects upload questions whose source coverage is inconsistent', () => {
  const data = { ...answer, source: { ...answer.source, truncated: true } };
  const state = { questions: { v: 1, at: first, data } };
  expect(() => validateUploadState(filename, { ...record, state }))
    .toThrow('The brief file is malformed: coverage');
});

test('keeps extra fields on stored Similar rows', () => {
  const paper = { paper_id: 1, title: 'Fold', venue: '', year: '', url: null,
    closeness: 'Close', in_library: false, library_row_id: null, extra: 'keep' };
  const value = { ...record, state: { similar: { state: 'done', papers: [paper] } } };
  expect(validateUploadState(filename, value)).toEqual(value);
});

test('joins independent review clocks and uses the JSON tie for each field', () => {
  const left = { folderId: 'folder-example', folderAt: second, done: true, doneAt: first, read: false, readAt: second };
  const right = { folderId: null, folderAt: first, done: false, doneAt: second, read: true, readAt: second, toRead: true };
  const expected = {
    folderId: 'folder-example', folderAt: second, done: false, doneAt: second,
    toRead: true, toReadAt: '', read: true, readAt: second,
  };
  expect(mergeUploadReview(left, right)).toEqual(expected);
  expect(mergeUploadState({ ...record, state: { review: left } }, { ...record, state: { review: right } }))
    .toEqual({ ...record, state: { review: expected } });
});

test('a removal beats newer edits and keeps the latest removal clock', () => {
  const early = validateUploadState(filename, { ...record, removed: first });
  const late = { ...record, removed: second };
  const edit = { ...record, state: { review: { done: true, doneAt: third } } };
  expect(mergeUploadState(edit, early)).toStrictEqual(early);
  expect(mergeUploadState(late, early)).toStrictEqual(late);
});

test('retains unknown features and joins lists and timed features by their own clocks', () => {
  const latestBrief = { ...brief, at: second };
  const latestQuestions = { v: 1, at: second, data: { paper: upload } };
  const removedList = { on: false, at: second, listId: 'list-example' };
  const left = { ...record, state: {
    brief: latestBrief, questions: { ...latestQuestions, at: first },
    lists: { ['__proto__']: { ...removedList, on: true, at: first }, Zeta: { on: true, at: first } },
    futureFeature: { at: second, detail: 'keep' }, oldFeature: { detail: 'preserve' },
  } };
  const right = { ...record, state: {
    brief, questions: latestQuestions, lists: { ['__proto__']: removedList },
    futureFeature: { at: first, detail: 'stale' },
  } };
  const expected = { ...record, state: {
    brief: latestBrief, futureFeature: { at: second, detail: 'keep' },
    lists: { Zeta: { on: true, at: first }, ['__proto__']: removedList },
    oldFeature: { detail: 'preserve' }, questions: latestQuestions,
  } };
  expect(JSON.stringify(mergeUploadState(left, right))).toBe(JSON.stringify(expected));
});

test('uses raw property order for timed feature ties', () => {
  const left = { at: first, title: 'Z' };
  const right = { title: 'A', at: first };
  expect(mergeUploadBrief(left, right)).toBe(right);
});

const waiting = { v: 1, state: 'waiting', attempts: 2, at: second, request_id: 'example', retry_at: 1, key_reloaded: false } as const;
const failed = { ...waiting, state: 'failed', at: first } as const;
const done = { v: 1, state: 'done', attempts: 1, at: first, papers: [] } as const;

test.each([
  ['done before higher attempts', done, { ...failed, attempts: 3 }],
  ['higher attempts before failed', waiting, { ...failed, attempts: 1 }],
  ['failed before newer waiting', failed, waiting],
  ['later clock', waiting, { ...waiting, at: first }],
  ['raw JSON tie', { ...failed, paper: 'Z' }, { paper: 'z', ...failed }],
] as const)('orders Similar results by %s', (_rule, winner, other) => {
  expect(similarMerge(other, winner)).toBe(winner);
  expect(similarMerge(winner, other)).toBe(winner);
});

test('merges index copies without a summary refresh taking over the title or review clock', () => {
  const left = {
    title: 'Renamed', titleAt: first, updated: second, folderId: 'folder-example', folderAt: second,
    renamed: true, similar: done, lists: { Sample: { on: true, at: second } },
  };
  const right = {
    title: 'Original', added: first, updated: third, brief: { ...brief, at: third }, folderId: null,
    folderAt: first, similar: waiting, lists: { Sample: { on: false, at: first } },
  };
  expect(mergeUploads({ [upload]: left }, { [upload]: right })).toEqual({ [upload]: {
    ...right, title: 'Renamed', titleAt: second, renamed: true, folderId: 'folder-example', folderAt: second,
    similar: done, lists: { Sample: { on: true, at: second } },
  } });
});

test('an index tombstone beats a newer live row', () => {
  const removed = { deleted: true, updated: first };
  expect(mergeUploads({ [upload]: removed }, { [upload]: { title: 'Old copy', updated: second } }))
    .toEqual({ [upload]: removed });
});

test('an invalid legacy list copy cannot replace a valid membership', () => {
  const valid = { Sample: { on: true, at: first } };
  const invalid = { Sample: { on: false, at: 'yesterday' } };
  expect(mergeUploads({ [upload]: { lists: valid } }, { [upload]: { lists: invalid } }))
    .toEqual({ [upload]: { lists: valid } });
});

test.each([
  { ...folders, id: 'folder-example' },
  { ...folders, reviewFolders: { example: folder } },
  { ...folders, reviewFolders: { 'folder-example': { ...folder, history: [{ name: 'Alpha', at: 1 }] } } },
])('rejects a malformed review folder record %j', (value) => {
  expect(() => validateReviewFolderRecord('up-review-folders-v1.json', value)).toThrow();
});

test('merges folder tombstones, creation, order and history and serializes ids in order', () => {
  const live = { ...folder, at: third, order: 3, history: [{ name: 'Beta', at: second }, { name: 'Alpha', at: first }] };
  const removed = {
    ...folder, name: 'Beta', names: ['Beta', 'Alpha'], created: second, at: second, order: 2, deleted: true,
    history: [{ name: 'Beta', at: second }, { name: 'Beta', at: first }],
  };
  const expected = {
    'folder-alpha': folder,
    'folder-zeta': { ...removed, names: ['Alpha', 'Beta'], created: first,
      history: [{ name: 'Alpha', at: first }, { name: 'Beta', at: first }, { name: 'Beta', at: second }] },
  };
  const left = { 'folder-zeta': live, 'folder-alpha': folder };
  const right = { 'folder-zeta': removed };
  expect(JSON.stringify(mergeReviewFolders(left, right))).toBe(JSON.stringify(expected));
  expect(mergeReviewFolders(right, left)).toEqual(expected);
});

test('uses the greater name on an equal folder clock and keeps the first otherwise exact tie', () => {
  const beta = { ...folder, name: 'Beta', names: ['Beta'], marker: 'first' };
  expect(mergeReviewFolders({ 'folder-example': folder }, { 'folder-example': beta }))
    .toEqual({ 'folder-example': { ...beta, names: ['Alpha', 'Beta'] } });
  expect(mergeReviewFolders({ 'folder-example': beta }, { 'folder-example': { ...beta, marker: 'second' } }))
    .toEqual({ 'folder-example': beta });
});

const vault = {
  async encryptJson(key: CryptoKey, value: unknown) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value)));
    return { v: 1, iv: Buffer.from(iv).toString('base64'), ct: Buffer.from(ct).toString('base64'), updated: first };
  },
  async decryptJson(key: CryptoKey, envelope: { iv: string; ct: string }): Promise<unknown> {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: Buffer.from(envelope.iv, 'base64') }, key, Buffer.from(envelope.ct, 'base64'),
    );
    return JSON.parse(new TextDecoder().decode(plain));
  },
};

test.each([
  [filename, { ...uploadState, state: { brief } }, 'A paper fold'],
  ['up-review-folders-v1.json', folders, 'Alpha'],
] as const)('validates %s after decrypting it without exposing the plaintext in the envelope', async (name, value, privateText) => {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const envelope = await vault.encryptJson(key, value);
  const plain = await vault.decryptJson(key, envelope);
  const validated = name === filename
    ? validateUploadState(name, plain)
    : validateReviewFolderRecord(name, plain);
  expect(JSON.stringify(validated)).toBe(JSON.stringify(value));
  expect(Object.keys(envelope)).toEqual(['v', 'iv', 'ct', 'updated']);
  expect(JSON.stringify(envelope)).not.toContain(JSON.stringify(privateText));
});
