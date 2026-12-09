import { createHash } from 'node:crypto';
import { beforeAll, expect, test, vi } from 'vitest';
import {
  canAcknowledgeChatOutbox, mergeChatCatalog, readChatFile, readChatRuntime, writeChatFile, writeChatRuntime,
  type ChatCatalog, type ChatTurn,
} from '../../src/data/formats/chat-files';
import { decryptJson, encryptJson } from '../../src/data/vault';

const identity = { target: 'example-target', vaultId: '11'.repeat(16), paper: 'example-paper-amber' };
const base = `annotations/chats/${identity.vaultId}/${identity.paper}/`;
const chatId = 'ab'.repeat(16);
const parent = '01'.repeat(16);
const left = '02'.repeat(16);
const right = '03'.repeat(16);
const upload = 'up-0123456789ab';
const catalogPath = `${base}catalog.json`;
const bucketPath = `${base}catalog/ab.json`;
const turnPath = `${base}turns/${parent}.json`;
const root = { v: 1, kind: 'chat-catalog', ...identity, buckets: ['ab'], active: null, removed: {} } as const;
const entry = { title: 'Example topic', created: 2, uploads: [], tips: [parent] };
const bucket = { v: 1, kind: 'chat-bucket', ...identity, bucket: 'ab', chats: { [chatId]: entry } } as const;
const turn = {
  v: 1, kind: 'chat-turn', ...identity, chatId, turnId: parent, parent: null, clock: 1,
  device: 'fixture', created: 2, source: 'api', model: null, status: 'complete',
  user: { text: 'A private question', quotes: [], mentions: [], auto: false },
  assistant: { text: 'A private answer' }, images: { count: 0, pages: [], crops: [], fingerprint: null },
} satisfies ChatTurn;
const catalog: ChatCatalog = { root, chats: bucket.chats, turns: { [parent]: turn } };
const source = { type: 'base64', media_type: 'image/png', data: 'AAEC' };
const row = {
  paper: identity.paper, id: chatId, revision: 3, system: '', tools: '', mixed: false, model: null,
  api: [{ role: 'user', content: [{ type: 'image', source }] }], shown: [], usage: [], turnIds: [left], ts: 2,
  checkpoint: 'Unfinished private answer',
  pending: {
    id: chatId, turnId: left, canonicalId: left, parent: null, revision: 3, api: 0, shown: 0,
    clock: 1, device: 'fixture', created: 2, images: turn.images, model: null, status: 'interrupted',
  },
};
const runtimePath = `${base}${chatId}/empty`;
const fingerprint = createHash('sha256').update('[]').digest('hex');
const imageId = createHash('sha256').update('["image/png","AAEC"]').digest('hex').slice(0, 32);
const imagePath = `${base}${chatId}/${imageId}`;
let key: CryptoKey;

beforeAll(async () => {
  key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
});

test.each([
  [catalogPath, root], [bucketPath, bucket], [turnPath, { ...turn, sourceId: null }],
])('round-trips the encrypted record at %s', async (path, record) => {
  const text = await writeChatFile(key, identity, path, record);
  const envelope: unknown = JSON.parse(text);
  expect(envelope && typeof envelope === 'object' && Object.keys(envelope).sort()).toEqual(['ct', 'iv', 'updated', 'v']);
  expect(text).not.toContain('private');
  expect(text).not.toContain(identity.paper);
  expect(await decryptJson(key, envelope)).toEqual(record);
  expect(await readChatFile(key, identity, path, text)).toEqual(record);
});

test.each([
  ['target', catalogPath, { ...root, target: 'another-target' }],
  ['vault', catalogPath, { ...root, vaultId: '22'.repeat(16) }],
  ['paper', catalogPath, { ...root, paper: 'another-paper' }],
  ['kind', catalogPath, bucket],
  ['active selection', catalogPath, { ...root, active: { chatId, anchor: null, clock: 0, device: '' } }],
  ['tombstone', catalogPath, { ...root, removed: { [chatId]: false } }],
  ['bucket path', `${base}catalog/cd.json`, bucket],
  ['bucket entry', bucketPath, { ...bucket, chats: { [chatId]: { ...entry, title: 'x'.repeat(81) } } }],
  ['turn path', `${base}turns/${left}.json`, turn],
  ['turn fields', turnPath, { ...turn, user: { ...turn.user, quotes: [{ text: 'a', page: 'one' }] } }],
])('rejects a malformed %s after authenticating the envelope', async (_field, path, record) => {
  const text = JSON.stringify(await encryptJson(key, record));
  await expect(readChatFile(key, identity, path, text)).rejects.toThrow('Invalid encrypted chat');
});

test.each([[catalogPath, root, 256 * 1024], [turnPath, turn, 1024 * 1024]])(
  'limits the original envelope bytes at %s', async (path, record, cap) => {
    const text = JSON.stringify(await encryptJson(key, record)).padEnd(cap, ' ');
    await expect(readChatFile(key, identity, path, text)).resolves.toEqual(record);
    await expect(readChatFile(key, identity, path, `${text} `)).rejects.toThrow('Chat is too large');
  },
);

test('rejects a turn whose envelope would exceed its size limit', async () => {
  const large = { ...turn, assistant: { text: 'x'.repeat(1024 * 1024) } };
  await expect(writeChatFile(key, identity, turnPath, large)).rejects.toThrow('Chat is too large');
});

test('keeps the exact existing ciphertext for an unchanged turn', async () => {
  const text = `${JSON.stringify(await encryptJson(key, turn))}\n`;
  expect(await writeChatFile(key, identity, turnPath, { ...turn, sourceId: undefined }, text)).toBe(text);
});

test('merges sibling tips and removes their ancestor tip', () => {
  const local = {
    ...catalog, chats: { [chatId]: { ...entry, tips: [parent, left], uploads: [upload] } },
    turns: { ...catalog.turns, [left]: { ...turn, turnId: left, parent } },
  };
  const remote = {
    root: { ...root, buckets: ['ab', 'cd'] },
    chats: { [chatId]: { ...entry, title: 'Canonical metadata', created: 10, tips: [right] } },
    turns: { [parent]: { ...turn, user: { auto: false, mentions: [], quotes: [], text: turn.user.text } },
      [right]: { ...turn, turnId: right, parent } },
  };
  const merged = mergeChatCatalog(local, remote);
  expect(merged.root.buckets).toEqual(['ab', 'cd']);
  expect(merged.chats[chatId]).toEqual({ created: 2, title: 'Canonical metadata', tips: [left, right], uploads: [upload] });
  expect(Object.keys(merged.turns).sort()).toEqual([parent, left, right]);
  expect(mergeChatCatalog(remote, local)).toEqual(merged);
});

test('rejects conflicting canonical content for one immutable turn id', () => {
  const conflicting = { ...catalog, turns: { [parent]: { ...turn, status: 'stopped' as const } } };
  expect(() => mergeChatCatalog(catalog, conflicting)).toThrow('Conflicting chat turn');
});

test('rejects a cycle in chat ancestry', () => {
  const cyclic = { ...catalog, turns: { [parent]: { ...turn, parent } } };
  expect(() => mergeChatCatalog(cyclic, cyclic)).toThrow('Invalid chat ancestry');
});

test.each([
  [{ clock: 2, device: 'a', anchor: parent }, { clock: 1, device: 'z', anchor: right }],
  [{ clock: 2, device: 'z', anchor: parent }, { clock: 2, device: 'a', anchor: right }],
  [{ clock: 2, device: 'z', anchor: right }, { clock: 2, device: 'z', anchor: parent }],
])('orders active selection by clock, device, then canonical content (%j vs %j)', (first, second) => {
  const local = { ...catalog, root: { ...root, active: { chatId, ...first } } };
  const remote = { ...catalog, root: { ...root, active: { chatId, ...second } } };
  expect(mergeChatCatalog(local, remote).root.active).toEqual(local.root.active);
  expect(mergeChatCatalog(remote, local).root.active).toEqual(local.root.active);
});

test.each([chatId, upload])('honors the removal of %s without reviving its chat or turn', (removed) => {
  const local = { ...catalog, chats: { [chatId]: { ...entry, uploads: [upload] } } };
  const remote = { root: { ...root, removed: { [removed]: true as const } }, chats: {}, turns: {} };
  const merged = mergeChatCatalog(local, remote);
  expect(merged.root.removed).toEqual({ [removed]: true, [chatId]: true });
  expect(merged.chats).toEqual({});
  expect(merged.turns).toEqual({});
});

test('keeps turns whose mention ids match inherited object properties', () => {
  const mentioned = { ...turn, user: { ...turn.user, mentions: [{ id: 'constructor', title: 'Example' }] } };
  const local = { ...catalog, turns: { [parent]: mentioned } };
  expect(mergeChatCatalog(local, local).turns[parent]).toEqual(mentioned);
});

test('acknowledges only the published revision after a newer edit enters the outbox', () => {
  const published = { revision: 1, notBefore: 981158406000 };
  const newer = { ...published, revision: 2 };
  expect(canAcknowledgeChatOutbox(newer, published.revision)).toBe(false);
  expect(canAcknowledgeChatOutbox(newer, newer.revision)).toBe(true);
  expect(canAcknowledgeChatOutbox({ revision: '2' }, newer.revision)).toBe(false);
});

test('round-trips a checkpoint with a Classic local image reference and no network call', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network disabled'));
  try {
    const record = await writeChatRuntime(key, identity, chatId, [], row);
    expect(record.path).toBe(runtimePath);
    expect(record.images.size).toBe(1);
    const image = record.images.get(imagePath);
    expect(image?.type).toBe('application/json');
    const imageText = await image?.text();
    expect(imageText).toBeDefined();
    expect(imageText).not.toContain('"data"');
    const imageEnvelope: unknown = JSON.parse(imageText ?? 'null');
    expect(await decryptJson(key, imageEnvelope)).toEqual({ ...identity, chatId, source });
    expect(JSON.stringify(record.env)).not.toContain(row.checkpoint);
    expect(await decryptJson(key, record.env)).toEqual({
      v: 1, kind: 'chat-runtime', ...identity, chatId, tip: null, fingerprint,
      row: { ...row, api: [{ role: 'user', content: [{ type: 'image', source: { type: 'scout-local', id: imagePath } }] }] },
    });
    expect(await readChatRuntime(key, identity, chatId, [], record.env, record.images)).toEqual(row);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('writes only the identity fields shared with a turn record', async () => {
  const { env, images } = await writeChatRuntime(key, turn, chatId, [], row);
  expect(await readChatRuntime(key, identity, chatId, [], env, images)).toEqual(row);
});

test('rejects an authenticated runtime with a malformed checkpoint', async () => {
  const env = await encryptJson(key, {
    v: 1, kind: 'chat-runtime', ...identity, chatId, tip: null, fingerprint, row: { ...row, checkpoint: 1 },
  });
  await expect(readChatRuntime(key, identity, chatId, [], env, new Map())).rejects.toThrow('Invalid encrypted chat');
});

test('falls back to text replay for a stale runtime fingerprint', async () => {
  const env = await encryptJson(key, {
    v: 1, kind: 'chat-runtime', ...identity, chatId, tip: null, fingerprint: '0'.repeat(64), row,
  });
  expect(await readChatRuntime(key, identity, chatId, [], env, new Map())).toBeNull();
});

test('falls back to text replay when a referenced local image is missing', async () => {
  const { env } = await writeChatRuntime(key, identity, chatId, [], row);
  expect(await readChatRuntime(key, identity, chatId, [], env, new Map())).toBeNull();
});

test.each([
  { ...identity, chatId: 'cd'.repeat(16), source },
  { ...identity, chatId, source: { ...source, data: 'AAAA' } },
])('rejects an authenticated local image with mismatched identity or digest', async (imageRecord) => {
  const { env } = await writeChatRuntime(key, identity, chatId, [], row);
  const swapped = await encryptJson(key, imageRecord);
  const images = new Map([[imagePath, new Blob([JSON.stringify(swapped)], { type: 'application/json' })]]);
  await expect(readChatRuntime(key, identity, chatId, [], env, images)).rejects.toThrow('Invalid local chat image');
});
