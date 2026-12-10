import { isRecord } from '../json';
import {
  mergeReviewFolders,
  mergeUploadBrief,
  mergeUploadReview,
  mergeUploads,
  similarMerge,
  validateReviewFolders,
} from './upload-state';

type Row = Record<string, unknown>;
type Uploads = ReturnType<typeof mergeUploads>;
type ReviewFolders = ReturnType<typeof mergeReviewFolders>;
type Similar = NonNullable<ReturnType<typeof similarMerge>>;
type Item = Row & { id: string; created?: string; updated?: string };
type Stroke = Item & { color: string; w: number; pts: [number, number][] };
type Hand = Row & { h: number; strokes: Stroke[]; px?: number };
type Entry = Item & { text: string; hand?: Hand };
type Annotation = Item & {
  kind: string;
  page: number;
  quote: string;
  rects: [number, number, number, number][];
  color?: string | null;
  note?: string;
  prefix?: string;
  suffix?: string;
  hand?: Hand;
};
type Ink = Stroke & { page: number };
type Counts = { h?: number; c?: number; g?: number; d?: number; updated?: string };
type Reading = Row & { at?: string; dev?: string; pos?: number; pages?: number; done?: boolean };
type ListMetadata = Row & { created?: string; at?: string; deleted?: boolean };

export type PaperNotes = Row & {
  v: 1;
  id: string;
  entries: Entry[];
  annos: Annotation[];
  ink: Ink[];
  deleted: Record<string, string>;
  pdf?: { fp?: string | null; url?: string | null } | null;
  uploadReview?: Row;
  uploadBrief?: Row;
  uploadSimilar?: Similar;
  reviewFolders?: ReviewFolders;
};

export type NotesIndex = Row & {
  v: 1;
  papers: Record<string, Counts>;
  colors?: Record<string, string>;
  colorsUpdated?: string;
  uploads?: Uploads;
  reviewFolders?: ReviewFolders;
  reading?: Record<string, Reading>;
  lists?: Record<string, ListMetadata>;
};

const wordJoiner = '\u2060';
const isString = (value: unknown) => typeof value === 'string';
const isFlag = (value: unknown) => typeof value === 'boolean';
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isPage = (value: unknown): value is number => isCount(value) && value >= 1;
const isColorName = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value) && !Object.hasOwn(Object.prototype, value);
const isItemId = (value: unknown): value is string => isColorName(value) && value !== 'new' && value !== 'panel';
export const isPaperId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(value)
  && !value.includes('..') && !Object.hasOwn(Object.prototype, value);
const isStringOrNull = (value: unknown) => value === null || typeof value === 'string';

function optional<T>(value: unknown, test: (value: unknown) => value is T): value is T | undefined {
  return value === undefined || test(value);
}

function isArrayOf<T>(value: unknown, test: (value: unknown) => value is T): value is T[] {
  return Array.isArray(value) && Array.from<unknown>(value).every(test);
}

function isMapOf<T>(
  value: unknown, key: (name: string) => boolean, test: (value: unknown) => value is T,
): value is Record<string, T> {
  return isRecord(value) && Object.entries(value).every(([name, row]) => key(name) && test(row));
}

function isItem(value: unknown): value is Item {
  return isRecord(value) && isItemId(value.id) && optional(value.created, isString) && optional(value.updated, isString);
}

function isStroke(value: unknown): value is Stroke {
  return isItem(value) && typeof value.color === 'string'
    && /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value.color)
    && isFiniteNumber(value.w) && value.w > 0
    && isArrayOf(value.pts, (point): point is [number, number] => isArrayOf(point, isFiniteNumber) && point.length === 2);
}

function isHand(value: unknown): value is Hand {
  return isRecord(value) && isFiniteNumber(value.h) && value.h > 0 && optional(value.px, isCount)
    && isArrayOf(value.strokes, isStroke) && new Set(value.strokes.map(stroke => stroke.id)).size === value.strokes.length;
}

function isUploadRow(value: unknown): value is Row {
  return isRecord(value)
    && ['title', 'fp', 'contentHash', 'added', 'updated', 'folderAt', 'doneAt', 'toReadAt', 'readAt']
      .every(field => optional(value[field], isString))
    && ['deleted', 'done', 'toRead', 'read'].every(field => optional(value[field], isFlag))
    && (value.folderId == null || typeof value.folderId === 'string' && /^folder-[a-z0-9-]+$/.test(value.folderId));
}

function isSimilar(value: unknown): value is Similar {
  return isRecord(value) && (value.state === 'waiting' || value.state === 'done' || value.state === 'failed')
    && optional(value.at, isString) && optional(value.attempts, isFiniteNumber);
}

export function hasHand(annotation: Annotation): boolean {
  return Boolean(annotation.hand?.strokes.length);
}

export function readPaperNotes(name: string, value: unknown): PaperNotes {
  if (!isRecord(value) || value.v !== 1 || !isPaperId(value.id) || name !== value.id + '.json'
    || !isMapOf(value.deleted, isItemId, isString)
    || !optional(value.notes, isString) || !optional(value.notesUpdated, isString)
    || !optional(value.entries, (items): items is Entry[] =>
      isArrayOf(items, (entry): entry is Entry => isItem(entry) && isString(entry.text) && optional(entry.hand, isHand)))
    || (value.entries === undefined && value.notes === undefined)
    || !isArrayOf(value.annos, (anno): anno is Annotation =>
      isItem(anno) && isString(anno.kind) && isString(anno.quote) && isPage(anno.page)
      && ['note', 'prefix', 'suffix'].every(field => optional(anno[field], isString))
      && (anno.color === null || anno.color === '' || optional(anno.color, isColorName))
      && isArrayOf(anno.rects, (rect): rect is Annotation['rects'][number] =>
        isArrayOf(rect, isFiniteNumber) && rect.length === 4 && (rect[2] ?? 0) > 0 && (rect[3] ?? 0) > 0)
      && anno.rects.length > 0 && optional(anno.hand, isHand))
    || !optional(value.ink, (items): items is Ink[] =>
      isArrayOf(items, (stroke): stroke is Ink => isStroke(stroke) && isPage(stroke.page)))
    || !(value.pdf === null || value.pdf === undefined || isRecord(value.pdf)
      && optional(value.pdf.fp, isStringOrNull) && optional(value.pdf.url, isStringOrNull))
    || !optional(value.uploadReview, isUploadRow) || !optional(value.uploadBrief, isRecord)
    || !optional(value.uploadSimilar, isSimilar)) {
    throw new Error('Invalid decrypted paper notes');
  }

  const { notes, notesUpdated, ...fields } = value;
  let entries = value.entries ?? [];
  const ink = value.ink ?? [];
  if (notes?.trim() && entries.length === 0) {
    const at = notesUpdated || new Date().toISOString();
    entries = [{ id: 'n' + Date.parse(at).toString(36), text: notes, created: at, updated: at }];
  }
  const ids = [...entries, ...value.annos, ...ink].map(item => item.id);
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate paper note item id');

  return {
    ...fields, v: 1, id: value.id, entries, ink, deleted: value.deleted,
    annos: value.annos.map(anno => anno.note === wordJoiner && hasHand(anno) ? { ...anno, note: '' } : anno),
    ...(value.reviewFolders === undefined ? {} : { reviewFolders: validateReviewFolders(value.reviewFolders) }),
  };
}

export function encodePaperNotes(notes: PaperNotes): PaperNotes {
  return {
    ...notes,
    annos: notes.annos.map(anno => hasHand(anno) && !anno.note?.trim() ? { ...anno, note: wordJoiner } : anno),
  };
}

export function mergePaperNotes(first: PaperNotes, second: PaperNotes, uploadRemoved = false): PaperNotes {
  if (first.id !== second.id) throw new Error('Cannot merge different papers');
  const deleted = { ...first.deleted, ...second.deleted };
  const removedAt = uploadRemoved ? new Date().toISOString() : null;

  function union<T extends Item>(left: T[], right: T[]): T[] {
    const items = new Map<string, T>();
    for (const item of [...left, ...right]) {
      const current = items.get(item.id);
      if (!current || (item.updated ?? '') > (current.updated ?? '')) items.set(item.id, item);
    }
    if (removedAt) {
      for (const item of items.values()) {
        const updated = item.updated ?? '';
        const stamp = updated > removedAt ? updated : removedAt;
        if ((deleted[item.id] ?? '') < stamp) deleted[item.id] = stamp;
      }
      return [];
    }
    return [...items.values()].filter(item => {
      const stamp = deleted[item.id];
      return !stamp || stamp < (item.updated ?? '');
    });
  }

  const pdf = second.pdf || first.pdf;
  const merged = {
    ...first, ...second, deleted,
    entries: union(first.entries, second.entries).sort((a, b) => (a.created ?? '').localeCompare(b.created ?? '')),
    annos: union(first.annos, second.annos),
    ink: union(first.ink, second.ink),
  };
  if (pdf === undefined) delete merged.pdf;
  else merged.pdf = pdf;
  if (uploadRemoved) {
    delete merged.uploadBrief;
    delete merged.uploadReview;
    delete merged.uploadSimilar;
  } else {
    const brief = mergeUploadBrief(first.uploadBrief, second.uploadBrief);
    const similar = similarMerge(first.uploadSimilar, second.uploadSimilar);
    if (brief) merged.uploadBrief = brief;
    if (similar) merged.uploadSimilar = similar;
    if (first.uploadReview || second.uploadReview) {
      merged.uploadReview = mergeUploadReview(first.uploadReview, second.uploadReview);
    }
  }
  if (first.reviewFolders || second.reviewFolders) {
    merged.reviewFolders = mergeReviewFolders(first.reviewFolders, second.reviewFolders);
  }
  return readPaperNotes(merged.id + '.json', merged);
}

export function indexCounts(notes: PaperNotes) {
  return {
    h: notes.annos.filter(anno => anno.kind === 'hl').length,
    c: notes.annos.filter(anno => anno.kind === 'note' || anno.note?.trim() || hasHand(anno)).length,
    g: notes.entries.length,
    d: notes.ink.length,
  };
}

export function isReadingEntry(row: unknown): row is Reading {
  return isRecord(row) && optional(row.at, isString) && optional(row.dev, isString) && optional(row.done, isFlag)
    && optional(row.pages, isCount) && (row.pos === undefined || isFiniteNumber(row.pos) && row.pos >= 1);
}

export function readNotesIndex(value: unknown): NotesIndex {
  if (!isRecord(value) || value.v !== 1 || !optional(value.colorsUpdated, isString)
    || !isMapOf(value.papers, isPaperId, (row): row is Counts =>
      isRecord(row) && optional(row.updated, isString) && ['h', 'c', 'g', 'd'].every(key => optional(row[key], isCount)))
    || !optional(value.colors, (colors): colors is Record<string, string> => isMapOf(colors, isColorName, isString))
    || !optional(value.reading, (reading): reading is Record<string, Reading> => isMapOf(reading, isPaperId, isReadingEntry))
    || !optional(value.lists, (lists): lists is Record<string, ListMetadata> =>
      isMapOf(lists, name => name !== '', (row): row is ListMetadata =>
        isRecord(row) && optional(row.created, isString) && optional(row.at, isString) && optional(row.deleted, isFlag)))
    || !optional(value.uploads, (uploads): uploads is Uploads =>
      isMapOf(uploads, isPaperId, (row): row is Uploads[string] =>
        isUploadRow(row) && optional(row.titleAt, isString) && optional(row.renamed, isFlag)
        && optional(row.brief, isRecord) && optional(row.similar, isSimilar)
        && (row.lists == null || isRecord(row.lists) && Object.values(row.lists).every(entry =>
          isRecord(entry) && isFlag(entry.on) && isString(entry.at) && optional(entry.listId, isString)))))) {
    throw new Error('Invalid decrypted notes index');
  }
  return {
    ...value, v: 1, papers: value.papers,
    ...(value.reviewFolders === undefined ? {} : { reviewFolders: validateReviewFolders(value.reviewFolders) }),
  };
}

export function mergeTimedRows<T extends { at?: string; updated?: string }>(
  first: Record<string, T> | undefined, second: Record<string, T> | undefined, clock: 'at' | 'updated',
): Record<string, T> {
  const rows = new Map(Object.entries(first ?? {}));
  for (const [name, row] of Object.entries(second ?? {})) {
    const prior = rows.get(name);
    if (!prior || (row[clock] ?? '') > (prior[clock] ?? '')) rows.set(name, row);
  }
  return Object.fromEntries(rows);
}

export function mergeNotesIndex(first: NotesIndex, second: NotesIndex): NotesIndex {
  const colors = (first.colorsUpdated ?? '') >= (second.colorsUpdated ?? '') ? first : second;
  const lists: Record<string, ListMetadata> = {};
  Object.setPrototypeOf(lists, null);
  for (const source of [first.lists, second.lists]) {
    for (const [name, row] of Object.entries(source ?? {})) {
      const previous = lists[name];
      const newer = !previous || (row.at ?? '') > (previous.at ?? '');
      const winner = newer ? row : previous;
      const other = newer ? previous : row;
      const choice = Object.hasOwn(winner, 'interest') ? winner : winner.deleted ? undefined : other;
      const merged = { ...winner };
      if (choice && Object.hasOwn(choice, 'interest')) {
        const interest = isString(choice.interest) ? choice.interest : null;
        const full = Array.isArray(choice.interests) ? choice.interests : other?.interests;
        merged.interest = interest;
        if (Array.isArray(full)) {
          merged.interests = isArrayOf(full, isString) && (full[0] || null) === interest
            ? [...new Set(full)] : interest ? [interest] : [];
        }
      }
      lists[name] = merged;
    }
  }
  return {
    v: 1,
    papers: mergeTimedRows(first.papers, second.papers, 'updated'),
    colors: colors.colors ?? {},
    colorsUpdated: colors.colorsUpdated ?? '',
    reading: mergeTimedRows(first.reading, second.reading, 'at'),
    lists,
    uploads: mergeUploads(first.uploads, second.uploads),
    reviewFolders: mergeReviewFolders(first.reviewFolders, second.reviewFolders),
  };
}
