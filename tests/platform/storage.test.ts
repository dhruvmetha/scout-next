import { afterEach, expect, test, vi } from 'vitest';
import scan from '../../docs/formats/classic-scan.json';
import { openStorageChannel, readStorage, watchStorage, withStorageLock, writeStorage } from '../../src/platform/storage';

const local = {
  scholar_target_v1: 'synthetic/papers@main',
  scholar_pat_verified_v1: { target: 'synthetic/papers@main', fingerprint: 'abc' },
  scholar_token_meta_v1: { v: 1, fingerprint: 'abc', expires: null, from: 'pasted' },
  scholar_token_link_v1: '981158406000',
  gh_pat: 'fixture-token',
  gh_pat_ok: 'abc',
  claude_api_key: 'fixture-key',
  claude_bridge_token: 'fixture-bearer',
  claude_bridge_token_origin: 'https://example.invalid',
  claude_bridge_url: 'http://127.0.0.1:9000',
  claude_bridge_local_token: 'fixture-local-bearer',
  scholar_library_cache_erasure: '0123456789abcdef',
  scholar_unpushed_v1: { savedAt: '2001-02-03T00:00:00Z', papers: {}, deleted: [] },
  scholar_last_saved: '981158406000',
  scholar_last_seen_v1: '2001-02-03',
  scholar_requests_v1: { v: 1, items: [] },
  scholar_list_meta_v1: {
    Moons: { at: '2001-02-03T00:00:00Z', deleted: true,
      restore: { ids: [], meta: null, created: '', definition: 'list-example', tab: false } },
  },
  scholar_list_evidence_v1: { Moons: { filled: false, gone: true } },
  scholar_project_v1: { name: 'Moons', filled: false },
  scholar_list_sort: { by: 'created', dir: 'asc' },
  scholar_list_order: 'published',
  scholar_feed_sort_v1: 'best',
  scholar_following_sort_v1: 'new',
  scholar_listpage_sort_v1: 'latest',
  scholar_search_sort_v1: 'best',
  scholar_filters_v1: { foryou: { venue: ['Fixture'], year: ['2001', 2002] } },
  scholar_filters_v2: { following: { venue: [], year: { mode: 'since', since: 2001 } } },
  scholar_reader_pos_v1: { 'example-paper': 2 },
  scholar_reading_v1: { 'example-paper': { pos: 2, pages: 0, at: '2001-02-03T00:00:00Z', dev: '' } },
  scholar_recent_reads: [{ id: 'example-paper', t: 981158406000 }],
  scholar_reader_dark: 'true',
  scholar_pencil_v1: { mode: 'read', hl: null, color: 'ink', size: 'medium' },
  scholar_pen_hl: 'orange',
  scholar_hw_color: 'black',
  scholar_panel_layout: { mode: 'stack', split: 0.5 },
  scholar_panel_frac: '0.4',
  scholar_panel_frac_side: '0.6',
  scholar_panel_tab: 'notes',
  scholar_rn_sort: 'page',
  scout_text_read_v1: '1.35',
  scout_text_notes_v1: '1.5',
  scout_chat_text_v1: '16.5',
  chat_effort: 'xhigh',
  scholar_review_folders_v1: { 'folder-example': { name: 'Moons' } },
  scholar_uploads_v1: { 'up-0123456789ab': { deleted: true, updated: '2001-02-03T00:00:00Z' } },
  scholar_upload_removals_v1: { 'up-0123456789ab': { pdf: false, notes: false, bridge: false, chats: false } },
  scholar_upload_brief_tries_v1: { 'up-0123456789ab': { tries: 1, at: 981158406000, running: true, failed: false } },
  scholar_similar_keys_v1: {},
  scholar_upload_pdf_sync_v1: { vault: 'example-vault', ids: {} },
};

const session = {
  owner_toast: 'out',
  scholar_upload_pending_v1: { target: 'example-target', id: null },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test.each(['preview', 'production'])('%s resolves every r49 key on each access', async (identity) => {
  vi.stubEnv('SCOUT_BUILD_IDENTITY', identity);
  vi.resetModules();
  const { readStorage, writeStorage, removeStorage } = await import('../../src/platform/storage');
  const prefix = identity === 'preview' ? 'sx-preview-' : '';
  expect(Object.keys(local).sort()).toEqual(Object.keys(scan.localStorage).sort());
  expect(Object.keys(session).sort()).toEqual(Object.keys(scan.sessionStorage).sort());
  for (const [area, fixtures] of [['local', local], ['session', session]] as const) {
    const values = new Map<string, string>();
    const getItem = vi.fn((name: string) => values.get(name) ?? null);
    vi.stubGlobal(area + 'Storage', {
      setItem: (name: string, value: string) => values.set(name, value),
      getItem,
      removeItem: (name: string) => values.delete(name),
    });
    for (const [name, value] of Object.entries(fixtures)) {
      getItem.mockClear();
      const physical = prefix + name;
      expect(readStorage(area, name)).toBeNull();
      writeStorage(area, name, value);
      expect([...values]).toEqual([[physical, typeof value === 'string' ? value : JSON.stringify(value)]]);
      expect(readStorage(area, name)).toEqual(value);
      expect(getItem.mock.calls).toEqual([[physical], [physical]]);
      removeStorage(area, name);
      expect(values.size).toBe(0);
    }
  }
});

test.each([
  ['local', 'scholar_token_meta_v1', '{"v":2,"fingerprint":"abc","expires":null,"from":"pasted"}'],
  ['local', 'scholar_filters_v1', '{"foryou":{"venue":[],"year":[{}]}}'],
  ['local', 'scholar_filters_v2', '{"search":{"year":{"mode":"since","since":[]}}}'],
  ['local', 'scholar_reader_pos_v1', '{"example-paper":"two"}'],
  ['local', 'scholar_reader_dark', 'yes'],
  ['local', 'scholar_unpushed_v1', '{"savedAt":"2001-02-03T00:00:00Z","listDefs":{"rows":[],"edits":{}}}'],
  ['session', 'scholar_upload_pending_v1', '{"target":"example-target","id":1}'],
] as const)('rejects malformed storage for %s/%s', (area, name, value) => {
  vi.stubGlobal(area + 'Storage', { getItem: () => value });
  expect(() => readStorage(area, name)).toThrow();
});

test('a storage event only notifies the matching identity and area', () => {
  const window = new EventTarget();
  const storage = {};
  vi.stubGlobal('window', window);
  vi.stubGlobal('localStorage', storage);
  const changed = vi.fn();
  const stop = watchStorage('local', 'gh_pat', changed);
  for (const [key, storageArea] of [
    ['gh_pat', storage],
    ['sx-preview-gh_pat', {}],
    [null, storage],
    ['sx-preview-gh_pat', storage],
  ]) {
    window.dispatchEvent(Object.assign(new Event('storage'), { key, storageArea }));
  }
  stop();
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'sx-preview-gh_pat', storageArea: storage }));
  expect(changed).toHaveBeenCalledTimes(1);
});

test('an update retains fields owned by Classic', () => {
  let saved = '{"mode":"side","first":"chat","split":0.5,"classicField":true}';
  vi.stubGlobal('localStorage', {
    getItem: () => saved,
    setItem: (_name: string, value: string) => { saved = value; },
  });
  const original = readStorage('local', 'scholar_panel_layout');
  if (!original || typeof original !== 'object') throw new Error('Layout was not read');
  writeStorage('local', 'scholar_panel_layout', { ...original, first: 'notes' });
  expect(JSON.parse(saved)).toEqual({ mode: 'side', first: 'notes', split: 0.5, classicField: true });
});

test('constructed locks resolve the whole logical name', async () => {
  const request = vi.fn((name: string, _options: LockOptions, work: LockGrantedCallback<unknown>) =>
    Promise.resolve(work({ name, mode: 'exclusive' })));
  vi.stubGlobal('navigator', { locks: { request } });
  for (const name of [
    'scholar_kept:download',
    'scout-upload-brief-queue:synthetic/papers@main',
    'scout-similar:synthetic/papers@main:example-paper',
    'scout-upload-pdf:synthetic/papers@main',
    'scout-chat-store:synthetic/papers@main:example-paper',
    'scout-api-chat:example-paper',
    'scout-paper-questions:synthetic/papers@main:example-paper',
  ]) {
    expect(await withStorageLock(name, {}, (lock) => lock?.name)).toBe('sx-preview-' + name);
  }
});

test('broadcasts reach only their own identity', async () => {
  const classic = new BroadcastChannel('scout-encrypted-chats');
  const preview = openStorageChannel('scout-encrypted-chats');
  try {
    const messages: unknown[] = [];
    const received = new Promise<void>((resolve) => {
      preview.onmessage = ({ data }: MessageEvent<unknown>) => {
        messages.push(data);
        if (data === 'selected identity') resolve();
      };
    });
    classic.postMessage('another identity');
    const sender = new BroadcastChannel('sx-preview-scout-encrypted-chats');
    try {
      sender.postMessage('selected identity');
      await received;
    } finally {
      sender.close();
    }
    expect(messages).toEqual(['selected identity']);
  } finally {
    preview.close();
    classic.close();
  }
});
