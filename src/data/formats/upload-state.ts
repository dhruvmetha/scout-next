type JsonObject = Record<string, unknown>;

type UploadReview = {
  folderId?: string | null;
  folderAt?: string;
  done?: boolean;
  doneAt?: string;
  toRead?: boolean;
  toReadAt?: string;
  read?: boolean;
  readAt?: string;
};
type Similar = JsonObject & { state: 'waiting' | 'done' | 'failed'; attempts?: number; at?: string };
type UploadListEntry = { on: boolean; at: string; listId?: string };
type UploadLists = Record<string, UploadListEntry>;
type UploadFeatures = Record<string, JsonObject | undefined> & {
  review?: UploadReview;
  brief?: JsonObject;
  similar?: Similar;
  lists?: UploadLists;
};
type UploadState = { v: 1; id: string; upload: string; state?: UploadFeatures; removed?: string };
type UploadRow = JsonObject & UploadReview & {
  title?: string;
  titleAt?: string;
  added?: string;
  updated?: string;
  deleted?: boolean;
  renamed?: boolean;
  brief?: JsonObject;
  similar?: Similar;
  lists?: UploadLists | null;
};
type ReviewFolder = JsonObject & {
  name: string;
  names: string[];
  history: { name: string; at: string }[];
  created?: string;
  at?: string;
  order: number;
  deleted?: boolean;
};
type ReviewFolders = Record<string, ReviewFolder>;

const folderId = /^folder-[a-z0-9-]+$/;
const folderRecordId = 'up-review-folders-v1';
const reviewFields = [
  ['folderId', 'folderAt', null], ['done', 'doneAt', false],
  ['toRead', 'toReadAt', false], ['read', 'readAt', false],
] as const;
const briefLimits = { headline: 300, summary: 4000, authors: 2000, abstract: 16000, title: 500 };

function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function date(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function validListEntry(name: string, entry: unknown): entry is UploadListEntry {
  return !!name && name.length <= 200 && object(entry) && typeof entry.on === 'boolean' && date(entry.at)
    && (entry.listId === undefined || (typeof entry.listId === 'string' && !!entry.listId && entry.listId.length <= 1000));
}

export function validateUploadReview(value: unknown): UploadReview {
  if (!object(value) || reviewFields.some(([field, stamp, fallback]) => {
    const entry = value[field];
    if (value[stamp] !== undefined && typeof value[stamp] !== 'string') return true;
    if (entry === undefined) return false;
    return fallback === null ? entry !== null && !(typeof entry === 'string' && folderId.test(entry))
      : typeof entry !== 'boolean';
  })) throw new Error('Invalid upload review');
  return value;
}

export function validateUploadState(
  name: string, value: unknown, briefFileOK: (data: unknown, paper: string, upload: true) => unknown,
): UploadState {
  const upload = /^upload-state-(up-[0-9a-f]{12})\.json$/.exec(name)?.[1];
  if (!upload || !object(value) || value.v !== 1 || value.id !== name.slice(0, -5) || value.upload !== upload
    || (value.removed !== undefined && !date(value.removed))
    || (value.state !== undefined && !object(value.state))) throw new Error('Invalid upload state');

  const state: UploadFeatures = {};
  for (const [key, feature] of Object.entries(value.state ?? {})) {
    if (!/^[a-z][A-Za-z0-9]{0,39}$/.test(key) || !object(feature)) throw new Error('Invalid upload feature');
    switch (key) {
      case 'review':
        validateUploadReview(feature);
        break;
      case 'brief':
        if (feature.v !== 1 || !date(feature.at) || Object.entries(briefLimits).some(([field, limit]) => {
          const text = feature[field];
          return typeof text !== 'string' || text.length > limit || (field !== 'abstract' && !text.trim());
        })) throw new Error('Invalid upload brief');
        break;
      case 'similar': {
        if (!['waiting', 'done', 'failed'].some(status => status === feature.state)
          || !Number.isSafeInteger(feature.attempts ?? 0) || (feature.at !== undefined && typeof feature.at !== 'string')
          || (feature.request_id !== undefined && typeof feature.request_id !== 'string')
          || (feature.retry_at !== undefined && !Number.isSafeInteger(feature.retry_at))
          || (feature.key_reloaded !== undefined && typeof feature.key_reloaded !== 'boolean')) {
          throw new Error('Invalid upload Similar state');
        }
        if (feature.papers === undefined) break;
        if (!Array.isArray(feature.papers) || feature.papers.length > 20) throw new Error('Invalid Similar papers');
        const seen = new Set<number>();
        const papers: unknown[] = feature.papers;
        for (const paper of papers) {
          if (!object(paper) || typeof paper.paper_id !== 'number' || !Number.isSafeInteger(paper.paper_id)
            || paper.paper_id < 1 || seen.has(paper.paper_id) || typeof paper.in_library !== 'boolean'
            || !['Very close', 'Close', 'Related'].some(label => label === paper.closeness)
            || typeof paper.title !== 'string' || !paper.title.trim() || paper.title.length > 1000
            || typeof paper.venue !== 'string' || paper.venue.length > 200
            || typeof paper.year !== 'string' || paper.year.length > 20
            || (paper.library_row_id === null ? paper.in_library : typeof paper.library_row_id !== 'string'
              || !/^[a-z0-9][a-z0-9-]{0,199}$/.test(paper.library_row_id) || paper.library_row_id.startsWith('up-'))) {
            throw new Error('Invalid Similar paper');
          }
          if (paper.url !== null) {
            if (typeof paper.url !== 'string' || paper.url.length > 2048) throw new Error('Invalid Similar paper URL');
            const url = new URL(paper.url);
            const path = decodeURIComponent(url.pathname);
            if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash
              || !(url.hostname === 'arxiv.org' && /^\/abs\/(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Za-z]{2})?\/\d{7})(?:v\d+)?$/.test(path)
                || url.hostname === 'doi.org' && /^\/10\.\d{4,9}\/\S+$/.test(path)
                  && Array.from(path).every(char => char.charCodeAt(0) >= 32))) {
              throw new Error('Invalid Similar paper URL');
            }
          }
          seen.add(paper.paper_id);
        }
        break;
      }
      case 'lists':
        if (Object.entries(feature).some(([list, entry]) => !validListEntry(list, entry))) {
          throw new Error('Invalid upload lists');
        }
        break;
      case 'questions':
        if (feature.v !== 1 || !date(feature.at)) throw new Error('Invalid upload questions');
        briefFileOK(feature.data, upload, true);
        break;
    }
    state[key] = feature;
  }
  return {
    ...value, v: 1, id: value.id, upload,
    ...(value.state === undefined ? {} : { state }),
    ...(value.removed === undefined ? {} : { removed: value.removed }),
  };
}

export function mergeUploadReview(a?: UploadReview | null, b?: UploadReview | null): UploadReview {
  const out: UploadReview = {};
  for (const [field, stamp, fallback] of reviewFields) {
    if (!(field in (a ?? {})) && !(field in (b ?? {}))) continue;
    const left = a?.[field] ?? fallback;
    const right = b?.[field] ?? fallback;
    const leftAt = a?.[stamp] ?? '';
    const rightAt = b?.[stamp] ?? '';
    const takeRight = rightAt > leftAt || rightAt === leftAt && JSON.stringify(right) > JSON.stringify(left);
    Object.assign(out, { [field]: takeRight ? right : left, [stamp]: takeRight ? rightAt : leftAt });
  }
  return out;
}

export function mergeUploadBrief<A extends JsonObject, B extends JsonObject>(
  a: A | null | undefined, b: B | null | undefined,
): A | B | undefined {
  if (!a || !b) return a ?? b ?? undefined;
  const at = (value: unknown) => (typeof value === 'string' || typeof value === 'number') ? value || '' : '';
  const left = at(a.at);
  const right = at(b.at);
  if (left !== right) return left > right ? a : b;
  return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
}

export function similarMerge(a?: Similar | null, b?: Similar | null): Similar | undefined {
  if (!a || !b) return a ?? b ?? undefined;
  if ((a.state === 'done') !== (b.state === 'done')) return a.state === 'done' ? a : b;
  const left = a.attempts ?? 0;
  const right = b.attempts ?? 0;
  if (left !== right) return left > right ? a : b;
  if (a.state !== b.state) return a.state === 'failed' ? a : b;
  return mergeUploadBrief(a, b);
}

function mergeUploadLists(a?: UploadLists | null, b?: UploadLists | null): UploadLists | null {
  const lists = new Map<string, UploadListEntry>();
  for (const source of [a, b]) for (const [name, entry] of Object.entries(source ?? {})) {
    if (validListEntry(name, entry)) lists.set(name, mergeUploadBrief(lists.get(name), entry) ?? entry);
  }
  return lists.size ? Object.fromEntries([...lists].sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0)) : null;
}

export function mergeUploadState(a?: UploadState | null, b?: UploadState | null): UploadState | null {
  if (!a || !b) return a ?? b ?? null;
  const { id, upload } = a;
  const removed = a.removed && b.removed ? [a.removed, b.removed].sort().at(-1) : a.removed ?? b.removed;
  if (removed) return { v: 1, id, upload, removed };
  const left = a.state ?? {};
  const right = b.state ?? {};
  const state: UploadFeatures = {};
  for (const key of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()) {
    if (key === 'review') {
      const review = mergeUploadReview(left.review, right.review);
      if (Object.keys(review).length) state.review = review;
    } else if (key === 'lists') {
      const lists = mergeUploadLists(left.lists, right.lists);
      if (lists) state.lists = lists;
    } else {
      const feature = key === 'similar' ? similarMerge(left.similar, right.similar)
        : mergeUploadBrief(Object.hasOwn(left, key) ? left[key] : undefined, Object.hasOwn(right, key) ? right[key] : undefined);
      if (feature) state[key] = feature;
    }
  }
  return { v: 1, id, upload, state };
}

export function mergeUploads(a?: Record<string, UploadRow> | null, b?: Record<string, UploadRow> | null) {
  const rows = new Map(Object.entries(a ?? {}));
  // A summary refresh advances the row clock without renaming the upload.
  const titleClock = (row: UploadRow) => row.updated === row.brief?.at
    ? row.titleAt || row.added || '' : (row.updated ?? '') > (row.titleAt ?? '') ? row.updated ?? '' : row.titleAt ?? '';
  for (const [id, row] of Object.entries(b ?? {})) {
    const old = rows.get(id);
    if (!old) { rows.set(id, row); continue; }
    if (JSON.stringify(old) === JSON.stringify(row)) continue;
    if (old.deleted || row.deleted) {
      rows.set(id, old.deleted && (!row.deleted || (old.updated ?? '') >= (row.updated ?? '')) ? old : row);
      continue;
    }
    const newer = (row.updated ?? '') > (old.updated ?? '') ? row : old;
    const older = newer === row ? old : row;
    const brief = mergeUploadBrief(old.brief, row.brief);
    const similar = similarMerge(old.similar, row.similar);
    const lists = mergeUploadLists(old.lists, row.lists);
    const named = [old, row].filter(entry => entry.title).sort((x, y) =>
      titleClock(y).localeCompare(titleClock(x)) || (y.updated ?? '').localeCompare(x.updated ?? '')
      || (y.title ?? '').localeCompare(x.title ?? ''))[0];
    rows.set(id, {
      ...older, ...newer, ...(similar ? { similar } : {}), ...(brief ? { brief } : {}), ...(lists ? { lists } : {}),
      ...(named?.title ? { title: named.title, titleAt: titleClock(named), ...(old.renamed || row.renamed ? { renamed: true } : {}) } : {}),
      ...mergeUploadReview(old, row),
    });
  }
  return Object.fromEntries(rows);
}

export function validateReviewFolders(value: unknown): ReviewFolders {
  if (!object(value)) throw new Error('Invalid upload review folders');
  const entries = Object.entries(value);
  if (!entries.every((entry): entry is [string, ReviewFolder] => {
    const [id, row] = entry;
    return folderId.test(id) && object(row) && typeof row.name === 'string' && !!row.name.trim() && row.name.length <= 200
      && Number.isFinite(row.order) && (row.deleted === undefined || typeof row.deleted === 'boolean')
      && (row.created === undefined || typeof row.created === 'string') && (row.at === undefined || typeof row.at === 'string')
      && Array.isArray(row.names) && row.names.every((name: unknown) => typeof name === 'string' && name.length <= 200)
      && Array.isArray(row.history) && row.history.every((item: unknown) =>
        object(item) && typeof item.name === 'string' && item.name.length <= 200 && typeof item.at === 'string');
  })) throw new Error('Invalid upload review folder');
  return Object.fromEntries(entries);
}

export function validateReviewFolderRecord(name: string, value: unknown) {
  if (name !== folderRecordId + '.json' || !object(value) || value.v !== 1 || value.id !== folderRecordId
    || !Array.isArray(value.entries) || value.entries.length || !Array.isArray(value.annos) || value.annos.length
    || !object(value.deleted) || Object.keys(value.deleted).length || (value.pdf !== null && value.pdf !== undefined)) {
    throw new Error('Invalid upload review folder record');
  }
  return {
    ...value, v: 1 as const, id: folderRecordId, entries: value.entries, annos: value.annos, deleted: value.deleted,
    ...(value.pdf === null ? { pdf: null } : {}),
    ...(value.reviewFolders === undefined ? {} : { reviewFolders: validateReviewFolders(value.reviewFolders) }),
  };
}

export function mergeReviewFolders(a?: ReviewFolders | null, b?: ReviewFolders | null): ReviewFolders {
  const rows = new Map<string, ReviewFolder>();
  for (const source of [a, b]) for (const [id, row] of Object.entries(source ?? {})) {
    const old = rows.get(id);
    const useNew = !old || (Boolean(old.deleted) !== Boolean(row.deleted) ? row.deleted
      : (row.at ?? '') > (old.at ?? '') || row.at === old.at && row.name > old.name);
    const history = old ? [...new Map([...old.history, ...row.history].map(item =>
      [JSON.stringify([item.at, item.name]), item])).values()] : [...row.history];
    rows.set(id, {
      ...(useNew ? row : old),
      ...(old ? { created: [old.created, row.created].filter(Boolean).sort()[0] ?? '', order: Math.min(old.order, row.order) } : {}),
      names: [...new Set([...(old?.names ?? []), ...row.names])].sort(),
      history: history.sort((x, y) => x.at.localeCompare(y.at) || x.name.localeCompare(y.name)),
    });
  }
  return Object.fromEntries([...rows].sort(([x], [y]) => x.localeCompare(y)));
}
