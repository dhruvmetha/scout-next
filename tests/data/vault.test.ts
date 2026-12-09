import { beforeAll, expect, test } from 'vitest';
import { createVault, decryptJson, encryptJson, unlockVault } from '../../src/data/vault';

const passphrase = 'example-passphrase';
const sample = {
  v: 1,
  kdf: 'PBKDF2-SHA256',
  iter: 600000,
  salt: 'C0nde8RVel19KKb1j9E5Bg==',
  check: {
    v: 1,
    iv: 'UAu1x5Li8ChYj/vc',
    ct: '8RbfEATXm44DogasBa9sUlN+nHAISEuI1EhSne6/OzDC9w==',
    updated: '2001-02-03T00:00:00.000Z',
  },
  updated: '2001-02-03T00:00:00.000Z',
};

let sampleKey: CryptoKey;
beforeAll(async () => {
  sampleKey = await unlockVault(sample, passphrase);
});

test('unlocks the published Classic vault', async () => {
  await expect(decryptJson(sampleKey, sample.check)).resolves.toBe('scholar-notes-v1');
});

test('uses the stored iteration count', async () => {
  const metadata = {
    ...sample,
    iter: 1000,
    check: { ...sample.check, ct: '7PvNZfCPSLj995QU1Wu9yk648fQteKCIWaTw8fk9XzdA6w==' },
  };
  await expect(unlockVault(metadata, passphrase)).resolves.toBeInstanceOf(CryptoKey);
});

test('rejects the wrong passphrase', async () => {
  await expect(unlockVault(sample, 'wrong-passphrase')).rejects.toMatchObject({ name: 'OperationError' });
});

test('rejects an authenticated check with the wrong value', async () => {
  const check = await encryptJson(sampleKey, 'wrong-vault-check');
  await expect(unlockVault({ ...sample, check }, passphrase)).rejects.toThrow('Invalid vault check');
});

test('rejects a tampered authentication tag', async () => {
  const ct = `${sample.check.ct.slice(0, -4)}8w==`;
  await expect(decryptJson(sampleKey, { ...sample.check, ct })).rejects.toMatchObject({ name: 'OperationError' });
});

test.each([
  ['envelope version', { v: 2 }],
  ['malformed base64', { ct: '!' }],
  ['noncanonical base64 padding bits', { ct: sample.check.ct.replace(/9w==$/, '9x==') }],
  ['IV length', { iv: sample.check.iv.slice(4) }],
  ['short tag', { ct: 'AAAA' }],
  ['ciphertext size', { ct: 'A'.repeat(6 * 1024 * 1024 + 4) }],
  ['envelope timestamp', { updated: 'invalid' }],
] as const)('rejects invalid %s', async (_field, invalid) => {
  await expect(decryptJson(sampleKey, { ...sample.check, ...invalid })).rejects.toThrow('Invalid vault envelope');
});

test.each([
  ['metadata version', { v: 2 }],
  ['KDF', { kdf: 'PBKDF2-SHA1' }],
  ['zero iterations', { iter: 0 }],
  ['fractional iterations', { iter: 1.5 }],
  ['salt length', { salt: 'AAAA' }],
  ['metadata timestamp', { updated: 'invalid' }],
] as const)('rejects invalid %s', async (_field, invalid) => {
  await expect(unlockVault({ ...sample, ...invalid }, passphrase)).rejects.toThrow('Invalid vault metadata');
});

test('validates the stored check envelope on unlock', async () => {
  await expect(unlockVault({ ...sample, check: null }, passphrase)).rejects.toThrow('Invalid vault envelope');
});

test('creates Classic v1 metadata and a non-extractable AES-256-GCM key', async () => {
  const { key, metadata } = await createVault(passphrase);
  expect(metadata).toMatchObject({ v: 1, kdf: 'PBKDF2-SHA256', iter: 600000 });
  expect(atob(metadata.salt)).toHaveLength(16);
  expect(btoa(atob(metadata.salt))).toBe(metadata.salt);
  expect(key.algorithm).toEqual({ name: 'AES-GCM', length: 256 });
  expect(key.extractable).toBe(false);
  await expect(decryptJson(key, metadata.check)).resolves.toBe('scholar-notes-v1');
  await expect(unlockVault(metadata, passphrase)).resolves.toBeInstanceOf(CryptoKey);
});

test("uses fresh IVs and preserves plaintext with Classic's envelope", async () => {
  const value = { annos: [{ note: '\u2060', hand: { h: 0.2, strokes: [{ pts: [[0.1, 0.2]] }] } }] };
  const first = await encryptJson(sampleKey, value);
  const second = await encryptJson(sampleKey, value);
  expect(first.iv).not.toBe(second.iv);
  for (const envelope of [first, second]) {
    expect(Object.keys(envelope).sort()).toEqual(['ct', 'iv', 'updated', 'v']);
    expect(envelope.v).toBe(1);
    expect(new Date(envelope.updated).toISOString()).toBe(envelope.updated);
    const iv = Buffer.from(envelope.iv, 'base64');
    const ct = Buffer.from(envelope.ct, 'base64');
    expect(iv).toHaveLength(12);
    expect(iv.toString('base64')).toBe(envelope.iv);
    expect(ct.toString('base64')).toBe(envelope.ct);
    expect(ct).toHaveLength(Buffer.byteLength(JSON.stringify(value)) + 16);
    await expect(decryptJson(sampleKey, envelope)).resolves.toEqual(value);
  }
});

test.each([
  ['invalid UTF-8', Buffer.from([0x22, 0xff, 0x22])],
  ['invalid JSON', Buffer.from('{')],
])('rejects authenticated plaintext with %s', async (_reason, plaintext) => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, sampleKey, plaintext);
  const envelope = { ...sample.check, iv: Buffer.from(iv).toString('base64'), ct: Buffer.from(ct).toString('base64') };
  await expect(decryptJson(sampleKey, envelope)).rejects.toThrow();
});

test('rejects input that cannot serialize to JSON', async () => {
  await expect(encryptJson(sampleKey, undefined)).rejects.toThrow(TypeError);
});
