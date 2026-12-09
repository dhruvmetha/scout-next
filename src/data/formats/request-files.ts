import { isRecord } from '../json';
import {
  decodeBase64Url, encodeBase64Url, hasKeys, importP256, isCount, isLibraryId, isStamp, readObject,
  type readSealingKey,
} from './worker-files';

const encoder = new TextEncoder();
const addInputCap = 2000;
const similarCap = 40 * 1024;
const similarPlaintextCap = 28000;
const stopCap = 512;
const controls = /\p{Cc}/gu;
const states = ['waiting', 'working', 'retrying', 'done', 'stopped', 'failed'];
const ordinaryReasons = [
  '', 'paused', 'limit', 'added', 'existing', 'later', 'not_found', 'ambiguous', 'private', 'unsaved', 'invalid',
  'expired', 'gone', 'answered', 'publishing', 'retry', 'not_in_library', 'no_pdf', 'unreadable', 'rejected', 'unavailable',
];

function isRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}

function checkIdentity(id: string, at: string) {
  if (!isRequestId(id) || !isStamp(at)) throw new Error('Invalid request identity');
}

function validAddInput(input: unknown): input is string {
  return typeof input === 'string' && !!input && input === input.trim() && input.isWellFormed()
    && input === input.replace(controls, ' ') && encoder.encode(input).length <= addInputCap;
}

export function encodeAddRequest(id: string, at: string, input: string, star: boolean) {
  checkIdentity(id, at);
  const clean = input.replace(controls, ' ').trim();
  let clipped = clean;
  if (encoder.encode(clean).length > addInputCap) {
    let length = 0;
    clipped = '';
    for (const char of clean) {
      length += encoder.encode(char).length;
      if (length > addInputCap) break;
      clipped += char;
    }
  }
  clipped = clipped.trim();
  if (!validAddInput(clipped)) throw new Error('Invalid add request input');
  return encoder.encode(JSON.stringify({ schema: 1, id, kind: 'add', input: clipped, star, at }));
}

export function encodeStopRequest(id: string, at: string) {
  checkIdentity(id, at);
  return encoder.encode(JSON.stringify({ schema: 1, id, at }));
}

export async function readRequest(path: string, bytes: Uint8Array) {
  const doc = readObject(bytes, similarCap, true);
  const { schema, id, at, kind } = doc;
  if (schema !== 1 || !isRequestId(id) || !isStamp(at) || path !== `requests/${id}.json`) {
    throw new Error('Invalid request identity');
  }
  const common = ['schema', 'id', 'kind', 'at'];
  if (kind === 'similar') {
    const { key_id, public_key, nonce, ciphertext } = doc;
    if (!hasKeys(doc, [...common, 'key_id', 'public_key', 'nonce', 'ciphertext']) || !isRequestId(key_id)
      || typeof public_key !== 'string' || typeof nonce !== 'string' || typeof ciphertext !== 'string') {
      throw new Error('Invalid Similar request');
    }
    await importP256(decodeBase64Url(public_key, 65));
    decodeBase64Url(nonce, 12);
    decodeBase64Url(ciphertext, 16, similarPlaintextCap + 16);
    return { schema, id, at, kind, key_id, public_key, nonce, ciphertext } as const;
  }
  if (bytes.length <= 8192) {
    if (kind === 'add' && hasKeys(doc, [...common, 'input', 'star']) && validAddInput(doc.input) && typeof doc.star === 'boolean') {
      return { schema, id, at, kind, input: doc.input, star: doc.star } as const;
    }
    if (kind === 'brief' && hasKeys(doc, [...common, 'paper']) && isLibraryId(doc.paper)) {
      return { schema, id, at, kind, paper: doc.paper } as const;
    }
  }
  throw new Error('Invalid request');
}

export function readStopRequest(path: string, bytes: Uint8Array) {
  const doc = readObject(bytes, stopCap, true);
  if (!hasKeys(doc, ['schema', 'id', 'at']) || doc.schema !== 1 || !isRequestId(doc.id) || !isStamp(doc.at)
    || path !== `requests/${doc.id}.stop.json`) {
    throw new Error('Invalid stop request');
  }
  return { schema: doc.schema, id: doc.id, at: doc.at };
}

export function acknowledgeCreate(original: Uint8Array, readback: Uint8Array | null) {
  return readback !== null && original.length === readback.length && original.every((byte, i) => byte === readback[i]);
}

function sealedReply(value: unknown, keyId: string) {
  if (!hasKeys(value, ['key_id', 'nonce', 'ciphertext']) || value.key_id !== keyId) throw new Error('Invalid sealed reply');
  return { iv: decodeBase64Url(value.nonce, 12), ciphertext: decodeBase64Url(value.ciphertext, 16, similarCap + 16) };
}

export function readRequestStatus(path: string, bytes: Uint8Array, request: {
  id: string;
} & ({ kind: 'add' | 'brief'; paper?: string } | { kind: 'similar'; key_id: string })) {
  const similar = request.kind === 'similar';
  const doc = readObject(bytes, similar ? 64 * 1024 : 8192);
  const { schema, id, kind, state, reason, at, next_at } = doc;
  const allowed = ['schema', 'id', 'kind', 'state', 'reason', 'at', 'next_at',
    ...(similar ? ['sealed'] : ['paper', 'added', 'existing'])];
  if (schema !== 1 || !isRequestId(id) || id !== request.id || path !== `requests/${id}.status.json`
    || kind !== request.kind || typeof state !== 'string' || !states.includes(state)
    || !isStamp(at) || !(next_at === null || isStamp(next_at)) || typeof reason !== 'string'
    || Object.keys(doc).some(key => !allowed.includes(key))) {
    throw new Error('Invalid request status');
  }
  if (similar) {
    if (state === 'stopped') throw new Error('Invalid Similar status');
    if (Object.hasOwn(doc, 'sealed')) sealedReply(doc.sealed, request.key_id);
    return { ...doc, schema, id, kind, state, at, next_at, reason: reason === 'sealed' || reason === 'reload' ? reason : '' };
  }
  const { paper, added, existing } = doc;
  if ((paper !== undefined && (!isLibraryId(paper) || paper !== request.paper))
    || (added !== undefined && (!Array.isArray(added) || added.length > 20 || !added.every(
      (row: unknown) => isRecord(row) && isLibraryId(row.id) && typeof row.title === 'string' && row.title.length <= 300,
    )))
    || (existing !== undefined && (!Array.isArray(existing) || existing.length > 20 || !existing.every(isLibraryId)))) {
    throw new Error('Invalid status papers');
  }
  return { ...doc, schema, id, kind, state, at, next_at, reason: ordinaryReasons.includes(reason) ? reason : '' };
}

type WorkerKey = Awaited<ReturnType<typeof readSealingKey>>;
type SimilarRequest = { id: string; key_id: string; at: string; public_key: string };

async function similarCipher(worker: WorkerKey, privateKey: CryptoKey, request: SimilarRequest, label: 'request' | 'response') {
  if (worker.key_id !== request.key_id) throw new Error('Invalid Similar key id');
  const context = `scout-similar-v1\n${request.id}\n${request.key_id}\n${request.at}\n${request.public_key}`;
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: worker.key }, privateKey, 256);
  const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: await crypto.subtle.digest('SHA-256', encoder.encode(context)),
    info: encoder.encode(`scout-similar-v1/${label}`),
  }, material, { name: 'AES-GCM', length: 256 }, false, [label === 'request' ? 'encrypt' : 'decrypt']);
  return { key, additionalData: encoder.encode(`${context}\n${label}`) };
}

export async function sealSimilarRequest(worker: WorkerKey, id: string, at: string, plaintext: unknown) {
  checkIdentity(id, at);
  if (!hasKeys(plaintext, ['title', 'abstract'])) throw new Error('Invalid Similar plaintext');
  const { title, abstract } = plaintext;
  for (const [value, limit] of [[title, 2000], [abstract, 24000]] as const) {
    if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() || value.includes('\0')
      || encoder.encode(value).length > limit) throw new Error('Invalid Similar plaintext');
  }
  const input = encoder.encode(JSON.stringify({ title, abstract }));
  if (input.length > similarPlaintextCap) throw new Error('Similar plaintext exceeds the worker size limit');
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const header = {
    schema: 1, id, kind: 'similar' as const, at, key_id: worker.key_id,
    public_key: encodeBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
    nonce: encodeBase64Url(iv),
  };
  const { key, additionalData } = await similarCipher(worker, pair.privateKey, header, 'request');
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData, tagLength: 128 }, key, input);
  const request = { ...header, ciphertext: encodeBase64Url(new Uint8Array(ciphertext)) };
  const bytes = encoder.encode(JSON.stringify(request));
  if (bytes.length > similarCap) throw new Error('Similar request exceeds its size limit');
  return { request, bytes, privateKey: pair.privateKey };
}

export async function openSimilarResponse(
  worker: WorkerKey,
  privateKey: CryptoKey,
  request: SimilarRequest,
  status: unknown,
) {
  if (!isRecord(status) || status.id !== request.id || status.kind !== 'similar' || status.state !== 'done'
    || status.reason !== 'sealed') throw new Error('Invalid Similar response status');
  const { iv, ciphertext } = sealedReply(status.sealed, request.key_id);
  const { key, additionalData } = await similarCipher(worker, privateKey, request, 'response');
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData, tagLength: 128 }, key, ciphertext);
  const doc = readObject(new Uint8Array(bytes), similarCap);
  if (!hasKeys(doc, ['state', 'papers']) || doc.state !== 'done' || !Array.isArray(doc.papers)
    || doc.papers.length > 20) throw new Error('Invalid Similar result');
  const seen = new Set<number>();
  const rows: unknown[] = doc.papers;
  const papers = rows.map(row => {
    if (!isRecord(row)) throw new Error('Invalid Similar paper');
    const { paper_id, title, venue, year, url, closeness, in_library, library_row_id } = row;
    if (!isCount(paper_id) || paper_id < 1 || seen.has(paper_id) || typeof title !== 'string' || !title.trim() || title.length > 1000
      || typeof venue !== 'string' || venue.length > 200 || typeof year !== 'string' || year.length > 20
      || (closeness !== 'Very close' && closeness !== 'Close' && closeness !== 'Related')
      || typeof in_library !== 'boolean' || (library_row_id !== null && !isLibraryId(library_row_id))
      || (in_library && !library_row_id)) throw new Error('Invalid Similar paper');
    if (url !== null) {
      if (typeof url !== 'string' || url.length > 2048) throw new Error('Invalid Similar paper link');
      const link = new URL(url);
      const path = decodeURIComponent(link.pathname);
      const arxiv = link.hostname === 'arxiv.org'
        && /^\/abs\/(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Za-z]{2})?\/\d{7})(?:v\d+)?$/.test(path);
      const doi = link.hostname === 'doi.org' && /^\/10\.\d{4,9}\/\S+$/i.test(path) && !/(?![\u007f-\u009f])\p{Cc}/u.test(path);
      if (link.protocol !== 'https:' || link.username || link.password || link.port || link.search || link.hash || (!arxiv && !doi)) {
        throw new Error('Invalid Similar paper link');
      }
    }
    seen.add(paper_id);
    return { paper_id, title, venue, year, url, closeness, in_library, library_row_id };
  });
  return { state: doc.state, papers };
}
