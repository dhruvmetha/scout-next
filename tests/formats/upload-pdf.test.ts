import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, expect, test, vi } from 'vitest';
import { decryptJson, encryptJson } from '../../src/data/vault';
import {
  mergeFetchedPdf, mergeUploadPdf, readUploadPdf, sealUploadPdf, shouldRemoveFetchedPdf, uploadPdfRemovals,
} from '../../src/data/formats/upload-pdf';

const pdf = Uint8Array.from(readFileSync(new URL('../spike/fixture.pdf', import.meta.url)));
const blob = new Blob([pdf], { type: 'application/pdf' });
const replacement = new Blob([pdf.subarray(0, -1), ' '], { type: 'application/pdf' });
const hash = createHash('sha256').update(pdf).digest('hex');
const salt = new Uint8Array(16).fill(1);
const vaultId = createHash('sha256').update(salt).digest('hex').slice(0, 32);
const upload = 'up-0123456789ab';
const nonce = '3'.repeat(32);
const folder = `annotations/uploads/${vaultId}/${upload}`;
const manifestPath = `${folder}/manifest.json`;
const manifestCap = 256 * 1024;
const encode = new TextEncoder();

function gitSha(bytes: Uint8Array) {
  return createHash('sha1').update(`blob ${String(bytes.length)}\0`).update(bytes).digest('hex');
}

let key: CryptoKey;
const parts: { sha: string; size: number }[] = [];
const blobs = new Map<string, Uint8Array<ArrayBuffer>>();
const manifest = { v: 1, kind: 'upload-pdf', vaultId, upload, size: pdf.length, hash, nonce, parts };

beforeAll(async () => {
  key = await crypto.subtle.importKey('raw', new Uint8Array(32).fill(2), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const halves = [pdf.subarray(0, 100), pdf.subarray(100)];
  for (const [i, bytes] of halves.entries()) {
    const iv = new Uint8Array(12).fill(i);
    const additionalData = encode.encode(`scout-upload-pdf/1/${vaultId}/${upload}/${nonce}/${String(i)}/2`);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, bytes);
    const sealed = Uint8Array.from([...iv, ...new Uint8Array(ct)]);
    const sha = gitSha(sealed);
    parts.push({ sha, size: bytes.length });
    blobs.set(sha, sealed);
  }
});

const readPart = (sha: string) => Promise.resolve(blobs.get(sha) ?? null);

async function readSample(changes: Record<string, unknown> = {}, getPart = readPart, contentHash = hash) {
  const envelope = await encryptJson(key, { ...manifest, ...changes });
  const bytes = encode.encode(JSON.stringify(envelope));
  return readUploadPdf({ key, salt, upload, contentHash }, () => Promise.resolve(bytes), getPart);
}

async function sealSample() {
  const publication = await sealUploadPdf({ key, salt, upload, contentHash: hash }, blob);
  if (!publication) throw new Error('Expected a publication');
  return publication;
}

test('reads a Classic two-part publication byte for byte', async () => {
  const envelope = await encryptJson(key, manifest);
  const bytes = encode.encode(JSON.stringify(envelope));
  const readManifest = vi.fn(() => Promise.resolve(bytes));
  const getPart = vi.fn(readPart);
  const result = await readUploadPdf({ key, salt, upload, contentHash: hash }, readManifest, getPart);
  expect(readManifest).toHaveBeenCalledWith(manifestPath, manifestCap);
  expect(getPart.mock.calls).toEqual(parts.map(part => [part.sha, part.size + 28]));
  expect(result?.hash).toBe(hash);
  expect(result?.blob.type).toBe('application/pdf');
  expect(await result?.blob.bytes()).toEqual(pdf);
});

test('distinguishes an absent manifest from a malformed one', async () => {
  await expect(readUploadPdf({ key, salt, upload }, () => Promise.resolve(null), readPart)).resolves.toBeNull();
  await expect(readUploadPdf({ key, salt, upload }, () => Promise.resolve(new Uint8Array()), readPart)).rejects.toThrow();
});

test('rejects a manifest path with an invalid upload id before reading it', async () => {
  const readManifest = vi.fn(() => Promise.resolve(null));
  await expect(readUploadPdf({ key, salt, upload: '../manifest.json' }, readManifest, readPart)).rejects.toThrow();
  expect(readManifest).not.toHaveBeenCalled();
});

test('rejects an oversized encrypted manifest', async () => {
  const envelope = JSON.stringify(await encryptJson(key, manifest));
  const oversized = encode.encode(envelope.padEnd(manifestCap + 1));
  await expect(readUploadPdf({ key, salt, upload }, () => Promise.resolve(oversized), readPart)).rejects.toThrow();
});

test('rejects a manifest encrypted with a different key', async () => {
  const other = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const bytes = encode.encode(JSON.stringify(await encryptJson(other, manifest)));
  await expect(readUploadPdf({ key, salt, upload }, () => Promise.resolve(bytes), readPart))
    .rejects.toMatchObject({ name: 'OperationError' });
});

test.each([
  ['version', { v: 2 }],
  ['kind', { kind: 'upload' }],
  ['vault', { vaultId: '0'.repeat(32) }],
  ['upload', { upload: 'up-abcdef012345' }],
  ['size limit', { size: 100 * 1024 * 1024 + 1 }],
  ['hash', { hash: 'invalid' }],
  ['nonce', { nonce: 'invalid' }],
  ['part count', { parts: Array<unknown>(1025).fill(null) }],
  ['part SHA', { parts: [{ sha: 'invalid', size: pdf.length }] }],
  ['part size limit', { parts: [{ sha: 'a'.repeat(40), size: 16 * 1024 * 1024 + 1 }] }],
  ['total part size', { size: pdf.length - 1 }],
] as const)('rejects an invalid manifest %s before reading parts', async (_label, changes) => {
  const getPart = vi.fn(readPart);
  await expect(readSample(changes, getPart)).rejects.toThrow();
  expect(getPart).not.toHaveBeenCalled();
});

test('rejects a manifest for a different recorded content hash', async () => {
  await expect(readSample({}, readPart, 'a'.repeat(64))).rejects.toThrow();
});

test('rejects the wrong sealed part length', async () => {
  const [first, ...rest] = parts;
  const sealed = first && (await readPart(first.sha))?.subarray(1);
  if (!first || !sealed) throw new Error('Expected a sealed part');
  const sha = gitSha(sealed);
  await expect(readSample({ parts: [{ ...first, sha }, ...rest] }, id => id === sha ? Promise.resolve(sealed) : readPart(id)))
    .rejects.toThrow('Invalid encrypted PDF part');
});

test('rejects the wrong Git blob SHA before authenticating a part', async () => {
  await expect(readSample({}, async sha => {
    const bytes = (await readPart(sha))?.slice();
    bytes?.fill(0xff, 0, 1);
    return bytes ?? null;
  })).rejects.toThrow('Invalid encrypted PDF part');
});

test('rejects swapped parts even when their sizes and Git SHAs match the manifest', async () => {
  await expect(readSample({ parts: parts.slice().reverse() })).rejects.toMatchObject({ name: 'OperationError' });
});

test('rejects bytes whose whole-file digest does not match the manifest', async () => {
  const wrong = 'a'.repeat(64);
  await expect(readSample({ hash: wrong }, readPart, wrong)).rejects.toThrow('Invalid encrypted PDF');
});

test('seals a PDF in Classic’s paths and authenticated format', async () => {
  const publication = await sealSample();
  expect(publication.folder).toBe(folder);
  const files = mergeUploadPdf(publication, [], false);
  expect(files).toHaveLength(2);
  const part = files.find(file => file.path.endsWith('.bin'));
  const file = files.find(file => file.path === manifestPath);
  if (!file || !part) throw new Error('Expected a manifest and a part');
  expect(part.path.slice(folder.length)).toMatch(/^\/[0-9a-f]{32}\.bin$/);
  expect(part.bytes).toHaveLength(pdf.length + 28);

  const outer = new TextDecoder().decode(file.bytes);
  const envelope: unknown = JSON.parse(outer);
  if (typeof envelope !== 'object' || envelope === null) throw new Error('Expected a vault envelope');
  expect(Object.keys(envelope).sort()).toEqual(['ct', 'iv', 'updated', 'v']);
  const opened = await decryptJson(key, envelope);
  if (typeof opened !== 'object' || opened === null || !('nonce' in opened) || typeof opened.nonce !== 'string') {
    throw new Error('Expected a manifest nonce');
  }
  expect(opened.nonce).toMatch(/^[0-9a-f]{32}$/);
  expect(opened).toEqual({
    v: 1, kind: 'upload-pdf', vaultId, upload, size: pdf.length, hash, nonce: opened.nonce,
    parts: [{ sha: gitSha(part.bytes), size: pdf.length }],
  });
  for (const secret of [upload, hash, opened.nonce, gitSha(part.bytes), 'upload-pdf', '%PDF']) {
    expect(outer).not.toContain(secret);
  }
  const additionalData = encode.encode(`scout-upload-pdf/1/${vaultId}/${upload}/${opened.nonce}/0/1`);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: part.bytes.subarray(0, 12), additionalData }, key, part.bytes.subarray(12),
  );
  expect(new Uint8Array(plain)).toEqual(pdf);
});

test('keeps a PDF with a mismatched hash on the device', async () => {
  await expect(sealUploadPdf({ key, salt, upload, contentHash: '0'.repeat(64) }, blob)).resolves.toBeNull();
});

test('keeps a PDF above the sync cap on the device', async () => {
  const mb = new Uint8Array(1024 * 1024);
  const large = new Blob([...Array<Uint8Array<ArrayBuffer>>(100).fill(mb), pdf]);
  await expect(sealUploadPdf({ key, salt, upload }, large)).resolves.toBeNull();
});

test('a conflicting publication discovered on reread wins', async () => {
  const publication = await sealSample();
  expect(mergeUploadPdf(publication, [], false)).toHaveLength(2);
  const other = new Map([[`${folder}/${'e'.repeat(32)}.bin`, Uint8Array.of(42)]]);
  for (const { path, bytes } of mergeUploadPdf(publication, [...other.keys()], false)) other.set(path, bytes);
  expect([...other]).toEqual([[`${folder}/${'e'.repeat(32)}.bin`, Uint8Array.of(42)]]);
});

test('a pending removal prevents publication', async () => {
  expect(mergeUploadPdf(await sealSample(), [], true)).toEqual([]);
});

test('removes only the upload’s manifest and valid part paths across vaults', () => {
  const otherVault = `annotations/uploads/${'a'.repeat(32)}/${upload}`;
  const part = `${otherVault}/${'b'.repeat(32)}.bin`;
  expect(uploadPdfRemovals(upload, [
    manifestPath, part, `${folder}/plain.bin`, part.replace(upload, 'up-abcdef012345'),
  ])).toEqual([{ path: manifestPath, bytes: null }, { path: part, bytes: null }]);
});

test('stores a fetched PDF as a raw Blob only when there is no local copy', () => {
  expect(mergeFetchedPdf(undefined, { blob, hash })).toEqual({ blob, hash });
  expect(mergeFetchedPdf(replacement, { blob, hash })).toBeNull();
});

test('the fetched-copy marker identifies the stored Blob for cleanup', async () => {
  await expect(shouldRemoveFetchedPdf(blob, hash)).resolves.toBe(true);
});

test('cleanup of an older fetched PDF leaves a locally replaced Blob alone', async () => {
  await expect(shouldRemoveFetchedPdf(replacement, hash)).resolves.toBe(false);
});

test('cleanup leaves a record that is not a raw Blob alone', async () => {
  await expect(shouldRemoveFetchedPdf({ blob }, hash)).resolves.toBe(false);
});
