import { isRecord } from './json';

const KDF = 'PBKDF2-SHA256';
const ITERATIONS = 600000;
const CHECK = 'scholar-notes-v1';

export function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function decodeBase64(value: unknown) {
  if (typeof value !== 'string' || value.length > 6 * 1024 * 1024) return null;
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    return null;
  }
  if (btoa(binary) !== value) return null;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export function validateEnvelope(envelope: unknown) {
  if (!isRecord(envelope) || envelope.v !== 1 || !isTimestamp(envelope.updated)) {
    throw new Error('Invalid vault envelope');
  }
  const iv = decodeBase64(envelope.iv);
  const ct = decodeBase64(envelope.ct);
  if (iv?.length !== 12 || !ct || ct.length < 16) throw new Error('Invalid vault envelope');
  return { iv, ct };
}

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const password = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    password, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

async function decrypt(key: CryptoKey, { iv, ct }: ReturnType<typeof validateEnvelope>): Promise<unknown> {
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
}

export async function createVault(passphrase: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  const check = await encryptJson(key, CHECK);
  return {
    key,
    metadata: { v: 1 as const, kdf: KDF, iter: ITERATIONS, salt: encodeBase64(salt), check, updated: check.updated },
  };
}

export function readVaultMetadata(metadata: unknown) {
  if (!isRecord(metadata) || metadata.v !== 1 || metadata.kdf !== KDF || !isTimestamp(metadata.updated)) {
    throw new Error('Invalid vault metadata');
  }
  const { iter, salt } = metadata;
  const saltBytes = decodeBase64(salt);
  if (typeof iter !== 'number' || !Number.isSafeInteger(iter) || iter <= 0 || typeof salt !== 'string' || saltBytes?.length !== 16) {
    throw new Error('Invalid vault metadata');
  }
  return { metadata: { ...metadata, iter, salt, updated: metadata.updated }, saltBytes, check: validateEnvelope(metadata.check) };
}

export async function checkVaultKey(key: CryptoKey, { check }: ReturnType<typeof readVaultMetadata>) {
  if (await decrypt(key, check) !== CHECK) throw new Error('Invalid vault check');
}

export async function unlockVault(metadata: unknown, passphrase: string): Promise<CryptoKey> {
  const meta = readVaultMetadata(metadata);
  const key = await deriveKey(passphrase, meta.saltBytes, meta.metadata.iter);
  await checkVaultKey(key, meta);
  return key;
}

export async function encryptJson(key: CryptoKey, value: unknown) {
  const json = JSON.stringify(value);
  if (!json) throw new TypeError('Value cannot be serialized as JSON');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(json));
  return { v: 1 as const, iv: encodeBase64(iv), ct: encodeBase64(new Uint8Array(ct)), updated: new Date().toISOString() };
}

export async function decryptJson(key: CryptoKey, envelope: unknown): Promise<unknown> {
  return decrypt(key, validateEnvelope(envelope));
}
