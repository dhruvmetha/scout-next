import { canonicalJson } from '../canonical-json';
import { decryptJson, encryptJson } from '../vault';

type ChatIdentity = { target: string; vaultId: string; paper: string };
type Selection = { chatId: string; anchor: string | null; clock: number; device: string };
type ChatEntry = { created: number; title: string; uploads: readonly string[]; tips: readonly string[] };
type ChatRoot = ChatIdentity & {
  v: 1; kind: 'chat-catalog'; buckets: readonly string[]; removed: Record<string, true>; active: Selection | null;
};
type ChatBucket = ChatIdentity & { v: 1; kind: 'chat-bucket'; bucket: string; chats: Record<string, ChatEntry> };
export type ChatTurn = ChatIdentity & {
  v: 1; kind: 'chat-turn'; chatId: string; turnId: string; parent: string | null;
  clock: number; device: string; created: number; source: 'api' | 'bridge'; sourceId?: string | null;
  model: string | null; status: 'complete' | 'stopped' | 'interrupted';
  user: { text: string; quotes: { text: string; page: number | null }[]; mentions: { id: string; title: string }[]; auto: boolean };
  assistant: { text: string };
  images: { count: number; pages: number[]; crops: number[][]; fingerprint?: string | null };
};
type ChatFile = ChatRoot | ChatBucket | ChatTurn;
export type ChatCatalog = { root: ChatRoot; chats: Record<string, ChatEntry>; turns: Record<string, ChatTurn> };

const chatIdPattern = /^[0-9a-f]{32}$/;
const bucketPattern = /^[0-9a-f]{2}$/;
const uploadPattern = /^up-[0-9a-f]{12}$/;
const fingerprintPattern = /^[0-9a-f]{64}$/;
const filePattern = /^(?:catalog\.json|catalog\/([0-9a-f]{2})\.json|turns\/([0-9a-f]{32})\.json)$/;
const turnFields = new Set([
  'v', 'kind', 'target', 'vaultId', 'paper', 'chatId', 'turnId', 'parent', 'clock', 'device', 'created',
  'source', 'sourceId', 'model', 'user', 'assistant', 'images', 'status',
]);
const encoder = new TextEncoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && chatIdPattern.test(value);
}

function isClock(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function hasIdentity(value: Record<string, unknown>, identity: ChatIdentity): boolean {
  return value.target === identity.target && value.vaultId === identity.vaultId && value.paper === identity.paper;
}

function requireChat(condition: boolean): asserts condition {
  if (!condition) throw new Error('Invalid encrypted chat');
}

function chatBase({ target, vaultId, paper }: ChatIdentity): string {
  requireChat(target.length > 0 && isId(vaultId) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(paper) &&
    !paper.includes('..') && !Object.hasOwn(Object.prototype, paper));
  return `annotations/chats/${vaultId}/${paper}/`;
}

function validateFile(value: unknown, identity: ChatIdentity, match: RegExpExecArray): asserts value is ChatFile {
  requireChat(isRecord(value) && value.v === 1 && hasIdentity(value, identity));
  const [, bucket, turn] = match;
  if (turn) {
    const { user, assistant, images } = value;
    requireChat(value.kind === 'chat-turn' && value.turnId === turn && isId(value.chatId) &&
      (value.parent === null || isId(value.parent)) && isClock(value.clock) &&
      typeof value.device === 'string' && Number.isFinite(value.created) &&
      (value.source === 'api' || value.source === 'bridge') &&
      (value.sourceId == null || typeof value.sourceId === 'string' && fingerprintPattern.test(value.sourceId)) &&
      (value.model === null || typeof value.model === 'string') &&
      (value.status === 'complete' || value.status === 'stopped' || value.status === 'interrupted') &&
      Object.keys(value).every((field) => turnFields.has(field)));
    requireChat(isRecord(user) && typeof user.text === 'string' && typeof user.auto === 'boolean' &&
      Array.isArray(user.quotes) && user.quotes.every((quote: unknown) =>
        isRecord(quote) && typeof quote.text === 'string' && (quote.page === null || Number.isSafeInteger(quote.page))) &&
      Array.isArray(user.mentions) && user.mentions.every((mention: unknown) =>
        isRecord(mention) && typeof mention.id === 'string' && typeof mention.title === 'string') &&
      isRecord(assistant) && typeof assistant.text === 'string');
    requireChat(isRecord(images) && typeof images.count === 'number' && Number.isSafeInteger(images.count) &&
      images.count >= 0 && Array.isArray(images.pages) && images.pages.every(Number.isSafeInteger) &&
      Array.isArray(images.crops) && images.crops.every((crop: unknown) =>
        Array.isArray(crop) && crop.length === 4 && crop.every(Number.isFinite)) &&
      (images.fingerprint == null || typeof images.fingerprint === 'string'));
  } else if (bucket) {
    requireChat(value.kind === 'chat-bucket' && value.bucket === bucket && isRecord(value.chats));
    for (const [id, entry] of Object.entries(value.chats)) {
      requireChat(isId(id) && id.startsWith(bucket) && isRecord(entry) && Number.isFinite(entry.created) &&
        typeof entry.title === 'string' && entry.title.length <= 80 && Array.isArray(entry.uploads) &&
        entry.uploads.every((upload: unknown) => typeof upload === 'string' && uploadPattern.test(upload)) &&
        Array.isArray(entry.tips) && entry.tips.every(isId));
    }
  } else {
    const { active, buckets, removed } = value;
    requireChat(value.kind === 'chat-catalog' && Array.isArray(buckets) &&
      buckets.every((id: unknown) => typeof id === 'string' && bucketPattern.test(id)) && isRecord(removed) &&
      Object.entries(removed).every(([id, deleted]) => deleted === true && (isId(id) || uploadPattern.test(id))) &&
      (active === null || isRecord(active) && isId(active.chatId) &&
        (active.anchor === null || isId(active.anchor)) && isClock(active.clock) && typeof active.device === 'string'));
  }
}

function matchFile(identity: ChatIdentity, path: string) {
  const base = chatBase(identity);
  const match = path.startsWith(base) ? filePattern.exec(path.slice(base.length)) : null;
  requireChat(match !== null);
  return match;
}

function checkSize(text: string, turn: string | undefined) {
  const cap = turn ? 1024 * 1024 : 256 * 1024;
  if (text.length > cap || encoder.encode(text).byteLength > cap) throw new Error('Chat is too large');
}

export async function readChatFile(key: CryptoKey, identity: ChatIdentity, path: string, text: string): Promise<ChatFile> {
  const match = matchFile(identity, path);
  checkSize(text, match[2]);
  const value = await decryptJson(key, JSON.parse(text));
  validateFile(value, identity, match);
  return value;
}

export async function writeChatFile(key: CryptoKey, identity: ChatIdentity, path: string, value: unknown, existing?: string) {
  const match = matchFile(identity, path);
  validateFile(value, identity, match);
  if (existing !== undefined) {
    const previous = await readChatFile(key, identity, path, existing);
    if (canonicalJson(previous) === canonicalJson(value)) return existing;
    if (value.kind === 'chat-turn') throw new Error('Conflicting chat turn');
  }
  const text = JSON.stringify(await encryptJson(key, value));
  checkSize(text, match[2]);
  return text;
}

export function mergeChatCatalog(local: ChatCatalog, remote: ChatCatalog): ChatCatalog {
  if (!hasIdentity(remote.root, local.root)) throw new Error('Chat identity differs');
  const turns = { ...local.turns };
  for (const [id, turn] of Object.entries(remote.turns)) {
    if (turns[id] && canonicalJson(turns[id]) !== canonicalJson(turn)) throw new Error('Conflicting chat turn');
    turns[id] = turn;
  }

  const removed = { ...local.root.removed, ...remote.root.removed };
  const chats: ChatCatalog['chats'] = {};
  for (const [id, entry] of Object.entries({ ...local.chats, ...remote.chats })) {
    const a = local.chats[id];
    const b = remote.chats[id];
    const best = a && b && canonicalJson(a) < canonicalJson(b) ? a : entry;
    const uploads = [...new Set([...(a?.uploads ?? []), ...(b?.uploads ?? [])])].sort();
    if (removed[id] === true || removed[local.root.paper] === true || uploads.some((upload) => removed[upload] === true)) {
      removed[id] = true;
      continue;
    }

    const tips = new Set([...(a?.tips ?? []), ...(b?.tips ?? [])]);
    for (const tip of [...tips]) {
      const seen = new Set([tip]);
      let current = turns[tip];
      while (current) {
        if (current.chatId !== id || current.parent && seen.has(current.parent)) throw new Error('Invalid chat ancestry');
        if (current.parent === null) break;
        seen.add(current.parent);
        tips.delete(current.parent);
        current = turns[current.parent];
      }
    }
    chats[id] = { ...best, created: Math.min(a?.created ?? Infinity, b?.created ?? Infinity), uploads, tips: [...tips].sort() };
  }
  const survivingTurns = Object.fromEntries(Object.entries(turns).filter(([, turn]) =>
    removed[turn.chatId] !== true && removed[turn.paper] !== true &&
    !turn.user.mentions.some((mention) => removed[mention.id] === true)));

  const a = local.root.active;
  const b = remote.root.active;
  // Keeping a removed selection preserves the tie result across successive merges.
  const active = !a ? b : !b ? a : a.clock !== b.clock ? (a.clock > b.clock ? a : b)
    : a.device !== b.device ? (a.device > b.device ? a : b) : (canonicalJson(a) >= canonicalJson(b) ? a : b);
  const buckets = [...new Set([...local.root.buckets, ...remote.root.buckets])].sort();
  return { root: { ...local.root, buckets, active, removed }, chats, turns: survivingTurns };
}

export function canAcknowledgeChatOutbox(current: unknown, publishedRevision: number): boolean {
  // Read the current revision in the same transaction that marks files clean.
  return current === undefined ? publishedRevision === 0 :
    isRecord(current) && isClock(current.revision) && current.revision === publishedRevision;
}

async function chatHash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(canonicalJson(value)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function validateRuntimeRow(row: unknown, identity: ChatIdentity, chatId: string): asserts row is Record<string, unknown> {
  requireChat(isRecord(row) && row.paper === identity.paper && row.id === chatId && Array.isArray(row.api) &&
    (row.checkpoint === undefined || typeof row.checkpoint === 'string') &&
    (row.pending === undefined || isRecord(row.pending)));
}

function* imageBlocks(value: unknown): Generator<[block: Record<string, unknown>, source: Record<string, unknown>]> {
  if (isRecord(value) && value.type === 'image' && isRecord(value.source)) {
    yield [value, value.source];
  } else if (Array.isArray(value) || isRecord(value)) {
    for (const child of Object.values(value)) yield* imageBlocks(child);
  }
}

async function localImagePath(base: string, source: Record<string, unknown>): Promise<string> {
  if (source.type !== 'base64' || typeof source.media_type !== 'string' || typeof source.data !== 'string') {
    throw new Error('Invalid local chat image');
  }
  return base + (await chatHash([source.media_type, source.data])).slice(0, 32);
}

export async function writeChatRuntime(
  key: CryptoKey, identity: ChatIdentity, chatId: string, turns: readonly ChatTurn[], row: Record<string, unknown>,
) {
  requireChat(isId(chatId));
  const base = `${chatBase(identity)}${chatId}/`;
  const { target, vaultId, paper } = identity;
  const header = { target, vaultId, paper, chatId };
  const copy: unknown = JSON.parse(JSON.stringify(row));
  validateRuntimeRow(copy, identity, chatId);
  const images = new Map<string, Blob>();
  for (const [block, source] of imageBlocks(copy.api)) {
    if (source.type !== 'base64') continue;
    const path = await localImagePath(base, source);
    if (!images.has(path)) {
      const envelope = await encryptJson(key, { ...header, source });
      images.set(path, new Blob([JSON.stringify(envelope)], { type: 'application/json' }));
    }
    block.source = { type: 'scout-local', id: path };
  }
  const tip = turns.at(-1)?.turnId ?? null;
  const env = await encryptJson(key, {
    v: 1, kind: 'chat-runtime', ...header, tip, fingerprint: await chatHash(turns), row: copy,
  });
  return { path: base + (tip ?? 'empty'), env, images };
}

export async function readChatRuntime(
  key: CryptoKey, identity: ChatIdentity, chatId: string, turns: readonly ChatTurn[],
  envelope: unknown, images: ReadonlyMap<string, Blob>,
) {
  requireChat(isId(chatId));
  const base = `${chatBase(identity)}${chatId}/`;
  const value = await decryptJson(key, envelope);
  requireChat(isRecord(value) && value.v === 1 && value.kind === 'chat-runtime' && hasIdentity(value, identity) &&
    isId(value.chatId) && (value.tip === null || isId(value.tip)) &&
    typeof value.fingerprint === 'string' && fingerprintPattern.test(value.fingerprint));
  validateRuntimeRow(value.row, identity, value.chatId);
  if (value.chatId !== chatId || value.tip !== (turns.at(-1)?.turnId ?? null) || value.fingerprint !== await chatHash(turns)) {
    return null;
  }
  for (const [block, source] of imageBlocks(value.row.api)) {
    if (source.type !== 'scout-local') continue;
    const { id } = source;
    if (typeof id !== 'string' || !id.startsWith(base) || !isId(id.slice(base.length))) {
      throw new Error('Invalid local chat image');
    }
    const blob = images.get(id);
    if (!blob) return null;
    if (blob.type !== 'application/json') throw new Error('Invalid local chat image');
    const image = await decryptJson(key, JSON.parse(await blob.text()));
    if (!isRecord(image) || !hasIdentity(image, identity) || image.chatId !== chatId ||
      !isRecord(image.source) || await localImagePath(base, image.source) !== id) {
      throw new Error('Invalid local chat image');
    }
    block.source = image.source;
  }
  return value.row;
}
