import { createHash } from 'node:crypto';
import { expect, expectTypeOf, test } from 'vitest';
import { briefAnswerText, mergeBriefAnswer, readBrief, readBriefAnswer, readBriefIndex } from '../../src/data/formats/brief-files';
import {
  acknowledgeCreate, encodeAddRequest, encodeStopRequest, openSimilarResponse, readRequestStatus, sealSimilarRequest,
} from '../../src/data/formats/request-files';
import { readActivity, readSealingKey, readTaste, sha256, type TasteFeedback } from '../../src/data/formats/worker-files';

const encoder = new TextEncoder();
const encode = (value: unknown) => encoder.encode(JSON.stringify(value));
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const at = '2001-02-03T00:00:00Z';
const id = '0123456789abcdef0123456789abcdef';
const paper = 'paper-moon';
const activity = {
  format: 'scout-activity-v1', generated_at: at, window_days: 7,
  added: { total: 1, by_source: { quickread: 1, harvest: 0, survey: 0, manual: 0, unknown: 0 } },
  turned_away: { total: 0, no_match: 0, touches_only: 0 },
  examples: { added: [{ id: paper, title: 'Paper moon', why: 'Folding' }], turned_away: [] },
  suggested: [{ name: 'Folding', level: 'probably', date: '2001-01-27' }],
  problems: { failed_passes: 0, waiting: 0 },
};
const activityV2 = {
  ...activity, format: 'scout-activity-v2',
  added: { ...activity.added, by_source: { ...activity.added.by_source, follow: 0 } },
  people: { suggested: [{ key: 'ada-fold', name: 'Ada Fold', openalex: '', reason: '', papers: 1 }], checks: [] },
};

test.each([activity, activityV2])('reads activity format $format', doc => {
  expect(readActivity(encode(doc))).toEqual(doc);
});

test.each([
  ['count mismatch', encode({ ...activity, added: { ...activity.added, total: 2 } })],
  ['out-of-window suggestion', encode({ ...activity, suggested: [{ ...activity.suggested[0], date: '2001-01-26' }] })],
  ['duplicate people', encode({ ...activityV2, people: { ...activityV2.people, suggested: [
    ...activityV2.people.suggested, ...activityV2.people.suggested,
  ] } })],
  ['BOM', encoder.encode('\uFEFF' + JSON.stringify(activity))],
  ['size', encoder.encode(JSON.stringify(activity) + ' '.repeat(65536))],
])('rejects activity with %s', (_, bytes) => {
  expect(() => readActivity(bytes)).toThrow();
});

const feedback = [[paper, 'true', '', '', ['Folds'], '', 'Moon', 'Fold']] satisfies TasteFeedback[];
const taste = {
  format: 'scout-taste-v1', recipe: 'cosine-contrast-weak-pass-v1', model: 'Qwen/Qwen3-Embedding-0.6B',
  revision: '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3', dim: 1024, preprocessing: 'qr-scholar-v1:document:512',
  generated_at: at, feedback_digest: sha(JSON.stringify([[paper, 'true', '', '', ['Folds'], '', sha('["Moon","Fold"]')]])),
  counts: { liked: 3, not_for_me: 3 }, scores: { [paper]: [sha('["Moon","Fold"]'), 0.5] },
};
const inputs = { now: Date.parse(at), feedback, papers: [{ id: paper, title: 'Moon', abstract: 'Fold' }] };

test('adopts taste scores bound to current feedback and paper text', async () => {
  const accepted = await readTaste(encode(taste), inputs);
  expect(accepted).toEqual({ generated_at: at, scores: new Map([[paper, 0.5]]) });
  await expect(readTaste(encode(taste), { ...inputs, papers: [{ id: paper, title: 'Moon', abstract: 'Changed' }] }))
    .resolves.toEqual({ generated_at: at, scores: new Map() });
});

test.each([
  ['changed feedback', encode({ ...taste, feedback_digest: '0'.repeat(64) }), inputs],
  ['stale timestamp', encode(taste), { ...inputs, now: inputs.now + 48 * 3600000 + 1 }],
  ['escaped duplicate key', encoder.encode(JSON.stringify(taste).replace('"liked":3', '"liked":2,"l\\u0069ked":3')), inputs],
  ['size', encoder.encode(JSON.stringify(taste) + ' '.repeat(4 * 1024 * 1024)), inputs],
  ['insufficient feedback counts', encode({ ...taste, counts: { ...taste.counts, liked: 2 } }), inputs],
])('rejects taste with %s', async (_, bytes, context) => {
  await expect(readTaste(bytes, context)).rejects.toThrow();
});

test('ignores a taste snapshot older than the newest accepted one', async () => {
  await expect(readTaste(encode(taste), { ...inputs, newest: '2001-02-03T00:00:01Z' })).resolves.toBeUndefined();
});

const questions = Array.from({ length: 10 }, (_, i) => ({ n: i + 1, key: String(i), label: `Fold ${(i + 1).toString()}?` }));
const source = { url: 'https://example.test/moon.pdf', sha256: sha('made-up PDF'), bytes: 11, pages_total: 2, pages_supplied: 1, chars: 10, truncated: true };
const answer = {
  schema: 1, paper, recipe: 'brief-v1', model: 'model', effort: 'low', instructions_sha256: sha('instructions'),
  answered_at: at, title: 'Paper moon', source, answers: questions.map(q => ({ ...q, answer: 'Folded [[p. 1 "moon"]].' })),
};
const answerBytes = encoder.encode(JSON.stringify(answer, null, 1) + '\n');
const file = {
  recipe: answer.recipe, sha256: sha(answerBytes), bytes: answerBytes.length, at, model: answer.model, effort: answer.effort,
  source_url: source.url, source_sha256: source.sha256, truncated: true, pages_supplied: 1, pages_total: 2, current: true,
};
const legacyEntry = { outcome: 'no_open_text', at, file: null };
const index = { schema: 1, recipe: 'brief-v2', questions, built_at: at, papers: {
  [paper]: { outcome: 'answered', at, file }, 'other-moon': legacyEntry,
} };
const indexPath = 'briefs/_index.json';
const answerPath = `briefs/${paper}.json`;

test('validates legacy brief entries without dropping their fields', () => {
  const legacy = { ...index, questions: questions.map(q => ({ ...q, answer: 'Legacy field' })) };
  expect(readBriefIndex(encode(legacy))).toStrictEqual(legacy);
  expect(() => readBriefIndex(encode({ ...index, papers: { [paper]: { ...index.papers[paper], file: null } } }))).toThrow();
});

test.each([
  ['relabeled current recipe', encode({ ...index, recipe: 'brief-v3' })],
  ['size', encoder.encode(JSON.stringify(index) + ' '.repeat(2 * 1024 * 1024))],
])('rejects a brief index with %s', (_, bytes) => {
  expect(() => readBriefIndex(bytes)).toThrow();
});

test('validates brief answers against their paper id', () => {
  const result = readBriefAnswer(answerPath, answerBytes);
  expect(result).toEqual(answer);
  expectTypeOf(result.source.bytes).toEqualTypeOf<number>();
  expectTypeOf(result.source.chars).toEqualTypeOf<number>();
  expect(() => readBriefAnswer('briefs/wrong-moon.json', answerBytes)).toThrow('The brief file is malformed: paper');
});

test('marks truncated brief JSON as invalid', () => {
  expect(() => readBriefAnswer(answerPath, encoder.encode('{')))
    .toThrow(expect.objectContaining({ briefWhy: 'invalid' }));
});

test.each([null, {}])('classifies a brief with no schema as malformed (%j)', value => {
  expect(() => readBriefAnswer(answerPath, encode(value)))
    .toThrow(expect.objectContaining({ message: 'The brief file is malformed: schema', briefWhy: 'invalid' }));
});

test('strips legacy citations from displayed answer text', () => {
  expect(briefAnswerText('Folded [[p. 1 "moon"]].')).toBe('Folded.');
});

test('refuses brief answers with inconsistent source coverage', () => {
  expect(() => readBriefAnswer(answerPath, encode({ ...answer, source: { ...source, truncated: false } }))).toThrow();
});

test('marks an invalid library answer as malformed like an upload answer', () => {
  const answers = answer.answers.map(row => row.n === 1 ? { ...row, answer: '\u007f' } : row);
  expect(() => readBriefAnswer(answerPath, encode({ ...answer, answers })))
    .toThrow(expect.objectContaining({ briefWhy: 'invalid' }));
});

test('hashes only the bytes covered by a buffer view', async () => {
  const bytes = encoder.encode('xmoony');
  await expect(sha256(new DataView(bytes.buffer, 1, 4))).resolves.toBe(sha('moon'));
});

const firstHead = '1'.repeat(40);
const secondHead = '2'.repeat(40);

function briefReader(read: (ref: string, path: string) => Uint8Array<ArrayBuffer> | null) {
  let ref = firstHead;
  return {
    head: () => {
      const current = ref;
      ref = secondHead;
      return Promise.resolve(current);
    },
    readAt: (head: string, path: string) => {
      const bytes = read(head, path);
      return Promise.resolve(bytes && {
        bytes, sha: createHash('sha1').update(`blob ${bytes.length.toString()}\0`).update(bytes).digest('hex'),
      });
    },
  };
}

test('reads an older recipe using its original answer bytes', async () => {
  const reader = briefReader((_, path) => path === indexPath ? encode(index) : answerBytes);
  await expect(readBrief(paper, reader)).resolves.toMatchObject({ state: 'answered', data: answer, old: 'recipe' });
});

test('reads a brief by id when the index is absent', async () => {
  const reader = briefReader((_, path) => path === answerPath ? answerBytes : null);
  await expect(readBrief(paper, reader)).resolves.toMatchObject({ state: 'answered', data: answer });
});

const differentAnswer = encoder.encode(new TextDecoder().decode(answerBytes).replace('Paper moon', 'Paper boon'));
test('accepts an answer that matches after rereading at the new head', async () => {
  const reader = briefReader((ref, path) => path === indexPath ? encode(index) : ref === firstHead ? differentAnswer : answerBytes);
  await expect(readBrief(paper, reader)).resolves.toMatchObject({ state: 'answered', data: answer });
});

test.each([
  ['digest', index, differentAnswer],
  ['byte count', { ...index, papers: { [paper]: { ...index.papers[paper], file: { ...file, bytes: file.bytes - 1 } } } }, answerBytes],
])('rereads both files once before refusing an answer with mismatched %s', async (_, remote, bytes) => {
  const reads: [string, string][] = [];
  const reader = briefReader((ref, path) => {
    reads.push([ref, path]);
    return path === indexPath ? encode(remote) : bytes;
  });
  await expect(readBrief(paper, reader)).rejects.toThrow(/mismatch/i);
  expect(reads).toEqual([[firstHead, indexPath], [firstHead, answerPath], [secondHead, indexPath], [secondHead, answerPath]]);
});

test('keeps a competing verified answer at the commit parent', async () => {
  const replacement = encode({ ...answer, title: 'Different moon' });
  await expect(mergeBriefAnswer(paper, encode(index), answerBytes, replacement))
    .resolves.toMatchObject({ state: 'answered', data: answer });
});

test('prepares an answer and its merged index together', async () => {
  const remote = encode({ ...index, papers: { 'other-moon': legacyEntry } });
  const result = await mergeBriefAnswer(paper, remote, null, answerBytes);
  expect(result.state).toBe('write');
  if (result.state !== 'write') return;
  expect(result.files.map(f => f.path)).toEqual([answerPath, indexPath]);
  expect(result.files[0].bytes).toEqual(answerBytes);
  expect(readBriefIndex(result.files[1].bytes)).toMatchObject({
    recipe: 'brief-v1', questions, papers: { [paper]: { outcome: 'answered', at, file }, 'other-moon': legacyEntry },
  });
});

const add = { schema: 1, id, kind: 'add', input: 'Paper moon', star: false, at };
const stop = { schema: 1, id, at };
const status = { schema: 1, id, kind: 'add' as const, state: 'done', reason: 'added', at, next_at: null, added: [{ id: paper, title: 'Paper moon' }] };
const statusPath = `requests/${id}.status.json`;

test('encodes Classic add bytes after replacing controls and clipping between characters', () => {
  const bytes = encodeAddRequest(id, at, ' \u0085' + 'x'.repeat(1998) + '\u0000🌙 ', false);
  const input = 'x'.repeat(1998);
  expect(bytes).toEqual(encode({ ...add, input }));
});

test('encodes Classic stop bytes', () => {
  expect(encodeStopRequest(id, at)).toEqual(encode(stop));
});

test.each([
  ['request', encode(add), encode({ at, schema: 1, id, kind: 'add', input: add.input, star: add.star })],
  ['stop', encode(stop), encode({ at, schema: 1, id })],
])('acknowledges a create only on exact %s readback', (_, original, different) => {
  expect(acknowledgeCreate(original, original.slice())).toBe(true);
  expect(acknowledgeCreate(original, different)).toBe(false);
  expect(acknowledgeCreate(original, null)).toBe(false);
});

test('validates status and clears unknown reasons', () => {
  expect(readRequestStatus(statusPath, encode({ ...status, reason: 'made up' }), { id, kind: 'add' }))
    .toEqual({ ...status, reason: '' });
  expect(() => readRequestStatus(statusPath, encode(status), { id, kind: 'brief', paper })).toThrow();
});

test('accepts upload-prefixed IDs in existing Add statuses', () => {
  const doc = { ...status, existing: ['up-example'] };
  expect(readRequestStatus(statusPath, encode(doc), { id, kind: 'add' }).existing).toEqual(doc.existing);
});

test('clears a null Add status reason', () => {
  expect(readRequestStatus(statusPath, encode({ ...status, reason: null }), { id, kind: 'add' }).reason).toBe('');
});

test('returns only public fields from added status rows', () => {
  const doc = { ...status, added: [{ id: paper, title: 'Paper moon', extra: 'discard' }] };
  expect(readRequestStatus(statusPath, encode(doc), { id, kind: 'add' }).added).toEqual(status.added);
});

test('enforces the smaller ordinary status size cap', () => {
  const bytes = encoder.encode(JSON.stringify(status) + ' '.repeat(8192));
  expect(() => readRequestStatus(statusPath, bytes, { id, kind: 'add' })).toThrow();
});

async function workerKeyFixture() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { privateKey: pair.privateKey, doc: {
    schema: 1, algorithm: 'P256-HKDF-SHA256-A256GCM', key_id: sha(raw).slice(0, 32), public_key: Buffer.from(raw).toString('base64url'),
  } };
}

test('validates a worker sealing key against the digest of its raw point', async () => {
  const { doc } = await workerKeyFixture();
  await expect(readSealingKey(encode(doc))).resolves.toMatchObject({ key_id: doc.key_id });
  await expect(readSealingKey(encode({ ...doc, key_id: '0'.repeat(32) }))).rejects.toThrow();
  await expect(readSealingKey(encoder.encode(JSON.stringify(doc) + ' '.repeat(4096)))).rejects.toThrow();
});

test('binds sealed Similar plaintext to the exact exchange and keeps it out of the request file', async () => {
  const worker = await workerKeyFixture();
  const { key_id } = worker.doc;
  const key = await readSealingKey(encode(worker.doc));
  const plaintext = { title: 'Private moon', abstract: 'An unpublished fold' };
  const { request, bytes, privateKey } = await sealSimilarRequest(key, id, at, plaintext);
  const text = new TextDecoder().decode(bytes);
  expect(text).not.toMatch(/title|abstract|Private moon|unpublished fold/);
  expect(JSON.parse(text)).toStrictEqual({
    schema: 1, id, kind: 'similar', at, key_id,
    public_key: request.public_key, nonce: request.nonce, ciphertext: request.ciphertext,
  });
  const peer = await crypto.subtle.importKey('raw', Buffer.from(request.public_key, 'base64url'), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, worker.privateKey, 256);
  const material = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const context = `scout-similar-v1\n${id}\n${key_id}\n${at}\n${request.public_key}`;
  const salt = await crypto.subtle.digest('SHA-256', encoder.encode(context));
  const cipher = (label: string) => crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(`scout-similar-v1/${label}`) },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
  const opened = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: Buffer.from(request.nonce, 'base64url'), additionalData: encoder.encode(context + '\nrequest'),
  }, await cipher('request'), Buffer.from(request.ciphertext, 'base64url'));
  expect(new TextDecoder().decode(opened)).toBe(JSON.stringify(plaintext));

  const publicPaper = {
    paper_id: 1, title: 'Paper moon', venue: '', year: '', url: 'https://doi.org/10.1234/paper-moon',
    closeness: 'Very close', in_library: true, library_row_id: paper,
  };
  const result = { state: 'done', papers: [{ ...publicPaper, extra: 'discard' }] };
  const iv = new Uint8Array(12);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(context + '\nresponse') }, await cipher('response'), encode(result),
  );
  const sealed = { key_id, nonce: Buffer.from(iv).toString('base64url'), ciphertext: Buffer.from(ciphertext).toString('base64url') };
  const reply = { schema: 1, id, kind: 'similar', state: 'done', reason: 'sealed', at, next_at: null, sealed };
  const status = readRequestStatus(statusPath, encode(reply), request);
  expect(status).toEqual(reply);
  await expect(openSimilarResponse(key, privateKey, request, status))
    .resolves.toStrictEqual({ state: 'done', papers: [publicPaper] });
  await expect(openSimilarResponse(key, privateKey, { ...request, at: '2001-02-03T00:00:01Z' }, status))
    .rejects.toThrow();
  expect(() => readRequestStatus(statusPath, encode({ ...reply, sealed: { ...sealed, key_id: '0'.repeat(32) } }), request)).toThrow();
});

test('rejects Similar plaintext whose JSON expansion exceeds the worker cap', async () => {
  const { doc } = await workerKeyFixture();
  const key = await readSealingKey(encode(doc));
  const request = sealSimilarRequest(key, id, at, { title: 'Moon', abstract: '"'.repeat(14000) });
  await expect(request.then(() => 'accepted')).rejects.toThrow(/size limit/);
});
