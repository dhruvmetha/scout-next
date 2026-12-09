import { gitBlobSha } from '../git-blob';
import { decryptJson, encryptJson } from '../vault';

const MiB = 1024 * 1024;
const maxPdfSize = 100 * MiB;
const partSize = 4 * MiB;
const maxPartSize = 16 * MiB;
const manifestCap = 256 * 1024;
const ivSize = 12;
const partOverhead = ivSize + 16;
const uploadId = /^up-[0-9a-f]{12}$/;
const sha256 = /^[0-9a-f]{64}$/;
const sha1 = /^[0-9a-f]{40}$/;
const id32 = /^[0-9a-f]{32}$/;
const encode = new TextEncoder();

interface UploadPdfContext {
  key: CryptoKey;
  salt: Uint8Array<ArrayBuffer>;
  upload: string;
  contentHash?: string;
}

interface UploadPdfPublication {
  folder: string;
  files: { path: string; bytes: Uint8Array<ArrayBuffer> }[];
}

interface FetchedPdf {
  blob: Blob;
  hash: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validSize(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max;
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function pdfHash(bytes: BufferSource) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

async function uploadLocation({ salt, upload }: UploadPdfContext) {
  if (!uploadId.test(upload)) throw new Error('Invalid upload id');
  const vaultId = (await pdfHash(salt)).slice(0, 32);
  return { vaultId, folder: `annotations/uploads/${vaultId}/${upload}` };
}

function partAad(vaultId: string, upload: string, nonce: string, index: number, count: number) {
  return encode.encode(['scout-upload-pdf', 1, vaultId, upload, nonce, index, count].join('/'));
}

export async function sealUploadPdf(context: UploadPdfContext, pdf: unknown): Promise<UploadPdfPublication | null> {
  if (!(pdf instanceof Blob) || !validSize(pdf.size, maxPdfSize)) return null;
  const { key, upload, contentHash } = context;
  const { vaultId, folder } = await uploadLocation(context);
  const bytes = new Uint8Array(await pdf.arrayBuffer());
  const hash = await pdfHash(bytes);
  if (contentHash && contentHash !== hash) return null;

  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const count = Math.ceil(bytes.length / partSize);
  const parts = [];
  const files = [];
  for (let index = 0; index < count; index++) {
    const plain = bytes.subarray(index * partSize, (index + 1) * partSize);
    const iv = crypto.getRandomValues(new Uint8Array(ivSize));
    const additionalData = partAad(vaultId, upload, nonce, index, count);
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, plain);
    const sealed = new Uint8Array(ivSize + ciphertext.byteLength);
    sealed.set(iv);
    sealed.set(new Uint8Array(ciphertext), ivSize);
    parts.push({ sha: await gitBlobSha(sealed), size: plain.length });
    files.push({ path: `${folder}/${hex(crypto.getRandomValues(new Uint8Array(16)))}.bin`, bytes: sealed });
  }
  const envelope = await encryptJson(key, { v: 1, kind: 'upload-pdf', vaultId, upload, size: bytes.length, hash, nonce, parts });
  files.push({ path: `${folder}/manifest.json`, bytes: encode.encode(JSON.stringify(envelope)) });
  return { folder, files };
}

export async function readUploadPdf(
  context: UploadPdfContext,
  readManifest: (path: string, cap: number) => Promise<Uint8Array<ArrayBuffer> | null>,
  readPart: (sha: string, cap: number) => Promise<Uint8Array<ArrayBuffer> | null>,
): Promise<FetchedPdf | null> {
  const { key, upload, contentHash } = context;
  const { vaultId, folder } = await uploadLocation(context);
  const bytes = await readManifest(`${folder}/manifest.json`, manifestCap);
  if (bytes === null) return null;
  if (bytes.length > manifestCap) throw new Error('Invalid encrypted PDF manifest');
  const envelope: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const manifest = await decryptJson(key, envelope);
  if (!isRecord(manifest) || manifest.v !== 1 || manifest.kind !== 'upload-pdf' ||
      manifest.vaultId !== vaultId || manifest.upload !== upload) {
    throw new Error('Invalid encrypted PDF manifest');
  }
  const { size, hash, nonce, parts: entries } = manifest;
  if (!validSize(size, maxPdfSize) || typeof hash !== 'string' || !sha256.test(hash) ||
      (contentHash && contentHash !== hash) || typeof nonce !== 'string' || !id32.test(nonce) ||
      !Array.isArray(entries) || !validSize(entries.length, 1024)) {
    throw new Error('Invalid encrypted PDF manifest');
  }

  const parts = [];
  const unvalidatedParts: unknown[] = entries;
  let total = 0;
  for (const entry of unvalidatedParts) {
    if (!isRecord(entry) || typeof entry.sha !== 'string' || !sha1.test(entry.sha) ||
        !validSize(entry.size, maxPartSize)) {
      throw new Error('Invalid encrypted PDF manifest');
    }
    parts.push({ sha: entry.sha, size: entry.size });
    total += entry.size;
  }
  if (total !== size) throw new Error('Invalid encrypted PDF manifest');

  const pdf = new Uint8Array(size);
  let offset = 0;
  for (const [index, part] of parts.entries()) {
    const length = part.size + partOverhead;
    const sealed = await readPart(part.sha, length);
    if (!sealed || sealed.length !== length || await gitBlobSha(sealed) !== part.sha) {
      throw new Error('Invalid encrypted PDF part');
    }
    const iv = sealed.subarray(0, ivSize);
    const additionalData = partAad(vaultId, upload, nonce, index, parts.length);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, sealed.subarray(ivSize));
    if (plain.byteLength !== part.size) throw new Error('Invalid encrypted PDF part');
    pdf.set(new Uint8Array(plain), offset);
    offset += plain.byteLength;
  }
  if (await pdfHash(pdf) !== hash) throw new Error('Invalid encrypted PDF');
  return { blob: new Blob([pdf], { type: 'application/pdf' }), hash };
}

export function mergeUploadPdf(publication: UploadPdfPublication, folderEntries: readonly unknown[], pendingRemoval: boolean) {
  return pendingRemoval || folderEntries.length ? [] : publication.files;
}

export function uploadPdfRemovals(upload: string, paths: readonly string[]) {
  if (!uploadId.test(upload)) throw new Error('Invalid upload id');
  const file = /^annotations\/uploads\/[0-9a-f]{32}\/(up-[0-9a-f]{12})\/(?:manifest\.json|[0-9a-f]{32}\.bin)$/;
  return paths.filter(path => file.exec(path)?.[1] === upload).map(path => ({ path, bytes: null }));
}

export function mergeFetchedPdf(current: unknown, fetched: FetchedPdf) {
  return current == null ? fetched : null;
}

export async function shouldRemoveFetchedPdf(current: unknown, markedHash: string) {
  // The storage caller applies cleanup to the same snapshot it checked.
  return current instanceof Blob && validSize(current.size, maxPdfSize) && sha256.test(markedHash) &&
    await pdfHash(await current.arrayBuffer()) === markedHash;
}
