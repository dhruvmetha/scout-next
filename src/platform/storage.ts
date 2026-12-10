import { storageName } from './identity';

type Area = 'local' | 'session';
type Check = (value: unknown) => boolean;

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown) => typeof value === 'string';
const boolean = (value: unknown) => typeof value === 'boolean';
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const stamp = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)
  && Number.isFinite(Date.parse(value));
const oneOf = (...values: string[]): Check => (value) => typeof value === 'string' && values.includes(value);
const optional = (check: Check): Check => (value) => value === undefined || check(value);
const nullable = (check: Check): Check => (value) => value === null || check(value);
const matches = (pattern: RegExp): Check => (value) => typeof value === 'string' && pattern.test(value);
const arrayOf = (check: Check): Check => (value) => Array.isArray(value) && value.every(check);
const mapOf = (check: Check): Check => (value) => record(value) && Object.values(value).every(check);
const fields = (checks: Record<string, Check>): Check => (value) => record(value)
  && Object.entries(checks).every(([key, check]) => check(Object.hasOwn(value, key) ? value[key] : undefined));

const target = matches(/^[a-z0-9_.-]+\/[a-z0-9_.-]+@\S+$/);
const fingerprint = matches(/^[0-9a-z]{1,7}$/);
const epoch = matches(/^\d{1,16}$/);
const feedOrder = oneOf('best', 'latest', 'new');
const textScale = oneOf('1', '1.1', '1.2', '1.35', '1.5');
export const highlightColors = ['orange', 'green', 'blue', 'red', 'purple'] as const;
const penColor = oneOf('black', 'ink', 'red', 'blue');
const panelTab = oneOf('chat', 'notes');
const fraction = (value: unknown) => typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value)
  && Number(value) > 0 && Number(value) <= 1;
const httpUrl = (value: unknown) => typeof value === 'string'
  && /^https?:$/.test(URL.parse(value)?.protocol ?? '');

const rawLocal: Readonly<Record<string, Check>> = {
  scholar_target_v1: target,
  scholar_token_link_v1: epoch,
  gh_pat: string,
  gh_pat_ok: fingerprint,
  claude_api_key: string,
  claude_bridge_token: string,
  claude_bridge_token_origin: httpUrl,
  claude_bridge_url: httpUrl,
  claude_bridge_local_token: string,
  scholar_library_cache_erasure: matches(/^[0-9a-f]{16}$/),
  scholar_last_saved: epoch,
  scholar_last_seen_v1: stamp,
  scholar_list_order: oneOf('best', 'added', 'published'),
  scholar_feed_sort_v1: feedOrder,
  scholar_following_sort_v1: feedOrder,
  scholar_listpage_sort_v1: feedOrder,
  scholar_search_sort_v1: feedOrder,
  scholar_reader_dark: oneOf('true', 'false'),
  scholar_pen_hl: oneOf(...highlightColors),
  scholar_hw_color: penColor,
  scholar_panel_frac: fraction,
  scholar_panel_frac_side: fraction,
  scholar_panel_tab: panelTab,
  scholar_rn_sort: oneOf('page', 'recent'),
  scout_text_read_v1: textScale,
  scout_text_notes_v1: textScale,
  scout_chat_text_v1: oneOf('13.5', '15', '16.5', '18', '20'),
  chat_effort: oneOf('low', 'medium', 'high', 'xhigh', 'max'),
};

const strings = arrayOf(string);
const rows = mapOf(record);
const directoryBackup = fields({ rows: arrayOf(record), loadedNames: strings, loadedFields: rows });
const year = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 1000 && value <= 9999;
const filterScreens = (check: Check) => fields({
  foryou: optional(check), following: optional(check), list: optional(check), search: optional(check),
});

const jsonLocal: Readonly<Record<string, Check>> = {
  scholar_pat_verified_v1: fields({ target, fingerprint }),
  scholar_token_meta_v1: fields({
    v: (value) => value === 1, fingerprint, expires: nullable(count), from: oneOf('pasted', 'link'), reminded: optional(stamp),
  }),
  scholar_unpushed_v1: fields({
    savedAt: stamp, papers: optional(rows), loadedPapers: optional(rows), deleted: optional(strings), gone: optional(rows),
    interests: optional(directoryBackup), groups: optional(directoryBackup),
    listDefs: optional(fields({ rows, edits: rows })),
    people: optional(fields({ edits: arrayOf((pair) => Array.isArray(pair) && pair.length === 2 && string(pair[0]) && record(pair[1])) })),
    daily: optional(fields({ document: record, restored: mapOf(record) })),
  }),
  scholar_requests_v1: fields({
    v: (value) => value === 1,
    items: arrayOf((value) => record(value) && string(value.id) && stamp(value.at)
      && (value.kind === 'add' ? string(value.input) : value.kind === 'brief' && string(value.paper))
      && ['star', 'fromSimilar', 'sent', 'stop', 'stopSent'].every((key) => boolean(value[key]))
      && nullable(stamp)(value.stopAt) && nullable(count)(value.ended)
      && nullable(fields({
        job: string, input: string, list: string, listId: nullable(string), ids: optional(strings),
        waiting: optional(boolean), settling: optional(boolean),
      }))(value.destination)
      && nullable(fields({ state: oneOf('done', 'stopped', 'failed'), reason: string, at: optional(stamp), added: strings, existing: strings }))(value.status)),
  }),
  scholar_list_meta_v1: mapOf(fields({
    created: optional(string), at: optional(stamp), deleted: optional(boolean), interest: optional(nullable(string)),
    interests: optional(strings), added: optional(mapOf(stamp)), notFor: optional(strings),
    restore: optional(fields({ ids: strings, meta: nullable(record), created: string, definition: nullable(string),
      interest: optional(nullable(string)), tab: boolean, undone: optional(boolean) })),
  })),
  scholar_list_evidence_v1: mapOf(fields({ filled: boolean, gone: boolean })),
  scholar_project_v1: fields({ name: string, filled: boolean }),
  scholar_list_sort: fields({ by: oneOf('name', 'created', 'updated'), dir: oneOf('asc', 'desc') }),
  scholar_filters_v1: filterScreens(fields({
    venue: optional(strings),
    year: optional(arrayOf((value) => typeof value === 'string' ? /^\d{4}$/.test(value) && year(Number(value)) : year(value))),
  })),
  scholar_filters_v2: filterScreens(fields({
    venue: optional((value) => Array.isArray(value) && value.length <= 200 && strings(value) && new Set(value).size === value.length),
    year: optional((value) => record(value) && (value.mode === 'any' || (value.mode === 'since' && year(value.since))
      || (value.mode === 'range' && year(value.from) && year(value.to)))),
  })),
  scholar_reader_pos_v1: mapOf(count),
  scholar_reading_v1: mapOf(fields({ pos: number, pages: number, at: stamp, dev: string, done: optional(boolean) })),
  scholar_recent_reads: (value) => Array.isArray(value) && value.length <= 60 && value.every(fields({ id: string, t: count })),
  scholar_pencil_v1: fields({ mode: oneOf('read', 'hl', 'write'), hl: nullable(oneOf(...highlightColors, 'note')),
    color: penColor, size: oneOf('fine', 'medium', 'bold') }),
  scholar_panel_layout: fields({ mode: optional(oneOf('tabs', 'stack', 'side')), first: optional(panelTab),
    split: optional((value) => typeof value === 'number' && value >= 0.2 && value <= 0.8) }),
  scholar_review_folders_v1: mapOf(fields({ name: string, names: optional(strings),
    history: optional(arrayOf(fields({ name: string, at: stamp }))), created: optional(string), at: optional(stamp),
    order: optional(number), deleted: optional(boolean) })),
  scholar_uploads_v1: mapOf((value) => record(value) && stamp(value.updated) && (value.deleted === true
    || (string(value.title) && optional(string)(value.titleGuess) && optional(string)(value.fp)
      && optional(string)(value.contentHash) && stamp(value.added) && optional(stamp)(value.titleAt)
      && optional(boolean)(value.renamed) && optional(nullable(record))(value.brief)
      && optional(nullable(record))(value.similar) && optional(nullable(rows))(value.lists)))),
  scholar_upload_removals_v1: mapOf(fields({ pdf: boolean, notes: boolean, bridge: boolean, chats: boolean,
    notesQueued: optional(boolean), remote: optional(boolean) })),
  scholar_upload_brief_tries_v1: mapOf(fields({ tries: count, at: count, running: boolean, failed: optional(boolean) })),
  scholar_similar_keys_v1: mapOf(fields({ target, pub: record, request: record, privateKey: record })),
  scholar_upload_pdf_sync_v1: fields({ vault: string, ids: mapOf(matches(/^[a-f0-9]{64}$/)) }),
};

const rawSession: Readonly<Record<string, Check>> = { owner_toast: oneOf('in', 'out', 'lost') };
const jsonSession: Readonly<Record<string, Check>> = {
  scholar_upload_pending_v1: fields({ target: string, id: nullable(string) }),
};

function storage(area: Area): Storage {
  return area === 'local' ? localStorage : sessionStorage;
}

export function readStorage(area: Area, name: string): unknown {
  const raw = storage(area).getItem(storageName(name));
  if (raw === null) return null;
  const rawChecks = area === 'local' ? rawLocal : rawSession;
  const jsonChecks = area === 'local' ? jsonLocal : jsonSession;
  const json = Object.hasOwn(jsonChecks, name);
  const checks = json ? jsonChecks : rawChecks;
  const value: unknown = json ? JSON.parse(raw) : raw;
  if (!Object.hasOwn(checks, name) || !checks[name]?.(value)) throw new TypeError(`Invalid browser storage value for ${name}`);
  return value;
}

// Format owners supply the full replacement so removals and tombstones survive.
export function writeStorage(area: Area, name: string, value: string | object): void {
  storage(area).setItem(storageName(name), typeof value === 'string' ? value : JSON.stringify(value));
}

export function removeStorage(area: Area, name: string): void {
  storage(area).removeItem(storageName(name));
}

export function watchStorage(area: Area, name: string, onChange: () => void): () => void {
  const key = storageName(name);
  const source = storage(area);
  const listener = (event: StorageEvent) => {
    if (event.storageArea === source && event.key === key) onChange();
  };
  window.addEventListener('storage', listener);
  return () => { window.removeEventListener('storage', listener); };
}

export function withStorageLock<T>(name: string, options: LockOptions, work: LockGrantedCallback<T>): Promise<T> {
  return navigator.locks.request(storageName(name), options, work);
}

export function openStorageChannel(name: string): BroadcastChannel {
  return new BroadcastChannel(storageName(name));
}
