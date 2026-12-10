import { test as base, type Page } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { buildScout } from './scout-server';

type ScoutBuild = Awaited<ReturnType<typeof buildScout>>;

export const scoutTest = base.extend<object, { scoutBuild: ScoutBuild; scoutIdentity: ScoutBuild['identity'] }>({
  scoutIdentity: ['preview', { scope: 'worker' }],
  scoutBuild: [async ({ scoutIdentity }, use) => {
    const build = await buildScout(scoutIdentity);
    try {
      await use(build);
    } finally {
      await rm(build.dir, { recursive: true, force: true });
    }
  }, { scope: 'worker', timeout: 120_000 }],
});

export const schemas = {
  scholar_library_cache: { version: 1, stores: ['entries'] },
  scholar_library_cache_fence: { version: 1, stores: ['fence'] },
  scholar_kept: { version: 1, stores: ['fails', 'meta', 'pdfs'] },
  scholar_notes: { version: 1, stores: ['files', 'keys'] },
  scholar_chats: { version: 2, stores: ['catalogs', 'chats', 'history', 'images', 'meta', 'outbox', 'runtime', 'turns'] },
  scholar_pdfs: { version: 1, stores: ['files'] },
  scholar_upload_state: { version: 1, stores: ['files'] },
  scholar_mycopy: { version: 1, stores: ['prefs', 'receipts'] },
} as const;

export const indexes = [
  { name: 'byChat', keyPath: 'chatKey', unique: false, multiEntry: false },
  { name: 'byPending', keyPath: 'pendingKey', unique: false, multiEntry: false },
];

const vaultId = '0123456789abcdef'.repeat(2);
export const chatPath = `annotations/chats/${vaultId}/example-paper/`;
export const upload = 'up-0123456789ab';

// WebKit needs a persistent profile to store IndexedDB Blobs.
export const test = scoutTest.extend({
  context: async ({ playwright, browserName, baseURL, proxy }, use) => {
    const context = await playwright[browserName].launchPersistentContext('', {
      ...(baseURL && { baseURL }), ...(proxy && { proxy }),
    });
    try {
      await use(context);
    } finally {
      await context.close();
    }
  },
});

export async function seedProfile(page: Page, prefix: string, label: string, {
  legacyChats = false, pdf,
}: { legacyChats?: boolean; pdf?: number[] } = {}) {
  return page.evaluate(async ({ schemas, indexes, prefix, label, legacyChats, pdf, vaultId, chatPath, upload }) => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const updated = '2001-02-03T00:00:00Z';
    async function encrypt(value: unknown) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value)));
      const env = { v: 1, iv: btoa(String.fromCharCode(...iv)), ct: btoa(String.fromCharCode(...new Uint8Array(ct))), updated };
      return { env, iv, ct };
    }
    const { env } = await encrypt(label);
    const dirty = { env, sha: null, base: null, dirty: true, extra: label };
    const checkpoint = {
      v: 1, kind: 'chat-runtime', target: 'synthetic/papers@main', vaultId, paper: 'example-paper',
      chatId: 'chat', tip: null, fingerprint: 'a'.repeat(64), row: { id: 'chat', checkpoint: label },
    };
    const { env: runtime, iv, ct } = await encrypt(checkpoint);
    const fixtures: Record<string, [string, string, unknown][]> = {
      scholar_library_cache: [
        ['entries', 'key', { key }],
        ['entries', 'file:papers_state.csv', { format: 'git-blob/aes-256-gcm/v1', target: 'synthetic/papers@main',
          branch: 'main', path: 'papers_state.csv', sha: '1'.repeat(40), size: label.length, iv, ct }],
      ],
      scholar_library_cache_fence: [['fence', 'generation', 4]],
      scholar_kept: [['pdfs', 'example-paper', new Blob([label], { type: 'application/pdf' })]],
      scholar_notes: [['keys', 'k', { key, salt: 'AAAAAAAAAAAAAAAAAAAAAA==' }], ['files', 'example-paper.json', dirty]],
      scholar_chats: [
        ['chats', 'example-paper', { paper: 'example-paper', id: 'legacy-chat', shown: [] }],
        ['history', 'example-paper.legacy-chat', { paper: 'example-paper', id: 'legacy-chat', shown: [] }],
        ['runtime', chatPath + 'chat/empty', runtime],
        ['turns', chatPath + 'turns/one.json', {
          env, dirty: true, path: chatPath + 'turns/one.json', chatKey: chatPath + 'chat', pendingKey: chatPath,
        }],
        ['outbox', chatPath, { revision: 1, notBefore: 981158406000, extra: label }],
      ],
      scholar_pdfs: [['files', upload, new Blob([pdf ? Uint8Array.from(pdf) : label], { type: 'application/pdf' })]],
      scholar_upload_state: [['files', 'upload-state-' + upload + '.json', dirty]],
      scholar_mycopy: [
        ['prefs', 'synthetic/papers@main', { plain: true, annotated: true, notesDone: true, folderDone: false, later: false }],
        ['receipts', 'synthetic/papers@main:example-paper:plain', {
          id: 'example-paper', kind: 'plain', filename: label + '.pdf', sourceHash: 'a'.repeat(64),
          outputHash: 'b'.repeat(64), revision: '', generation: 0,
        }],
      ],
    };
    for (const [name, { version, stores }] of Object.entries(schemas)) {
      // Seed production chats at v1 to exercise the real upgrade with both legacy rows present.
      const legacy = legacyChats && name === 'scholar_chats';
      const seeded = fixtures[name]?.filter(([store]) => !legacy || store === 'chats' || store === 'history') ?? [];
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(prefix + name, legacy ? 1 : version);
        open.onupgradeneeded = () => {
          for (const store of legacy ? ['chats', 'history'] : stores) {
            const created = open.result.createObjectStore(store);
            if (store === 'turns') for (const index of indexes) created.createIndex(index.name, index.keyPath);
          }
        };
        open.onerror = () => { reject(open.error ?? new Error(name)); };
        open.onsuccess = () => {
          const db = open.result;
          const transaction = db.transaction(Array.from(db.objectStoreNames), 'readwrite');
          transaction.oncomplete = () => { db.close(); resolve(); };
          transaction.onabort = () => { db.close(); reject(transaction.error ?? new Error(name)); };
          for (const [store, id, value] of seeded) transaction.objectStore(store).put(value, id);
        };
      });
    }
    localStorage.setItem(prefix + 'gh_pat', label);
    localStorage.setItem(prefix + 'claude_api_key', label);
    localStorage.setItem(prefix + 'claude_bridge_local_token', label);
    localStorage.setItem(prefix + 'scholar_requests_v1', '{"v":1,"items":[]}');
    localStorage.setItem(prefix + 'scholar_reader_dark', prefix ? 'true' : 'false');
    localStorage.setItem(prefix + 'scholar_library_cache_erasure', '0123456789abcdef');
    localStorage.setItem(prefix + 'scholar_unpushed_v1', '{"savedAt":"2001-02-03T00:00:00Z"}');
    sessionStorage.setItem(prefix + 'scholar_upload_pending_v1', '{"target":"synthetic/papers@main","id":"up-0123456789ab"}');
    return dirty;
  }, { schemas, indexes, prefix, label, legacyChats, pdf, vaultId, chatPath, upload });
}
