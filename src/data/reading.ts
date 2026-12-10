import { readStorage, withStorageLock, writeStorage } from '../platform/storage';
import { isPaperId, isReadingEntry, mergeTimedRows, type NotesIndex } from './formats/notes';
import { isRecord } from './json';
import type { openFixtureLibrary } from './library';
import type { NotesVault } from './notes-sync';

type Reading = NonNullable<NotesIndex['reading']>;
type Entry = Reading[string];
type Paper = { id: string; uploaded?: boolean; is_read?: string; is_hidden?: string };
type Position = { paperId: string; pos: number; pages: number };
type Notes = {
  vault: NotesVault;
  index: NotesIndex;
  readIndex(): Promise<NotesIndex>;
  updateIndex(update: (current: NotesIndex) => NotesIndex): Promise<NotesIndex>;
};

const readingKey = 'scholar_reading_v1';
const legacyKey = 'scholar_reader_pos_v1';
const recentWindow = 30 * 86_400_000;
const indexRefreshInterval = 60_000;

export function readingOrder(
  papers: readonly Paper[], local: Reading, indexReading: Reading | undefined,
  { now, dbOnly, everything }: { now: number; dbOnly: boolean; everything: boolean },
): { paperId: string; entry: Entry }[] {
  const byId = new Map(papers.map(paper => [paper.id, paper]));
  const ordered = [];
  for (const [paperId, entry] of Object.entries(mergeTimedRows(local, indexReading, 'at'))) {
    if (entry.done || !((entry.pos ?? 0) >= 2)) continue;
    if (!everything && !(Date.parse(entry.at ?? '') >= now - recentWindow)) continue;
    const paper = byId.get(paperId);
    if (!paper || (paper.uploaded ? dbOnly : paper.is_read === 'true' || paper.is_hidden === 'true')) continue;
    ordered.push({ paperId, entry });
  }
  return ordered.sort((a, b) => (b.entry.at ?? '').localeCompare(a.entry.at ?? ''));
}

export function readerPosition(scrollTop: number, height: number, pages: readonly { page: number; top: number; height: number }[]) {
  const page = pages.findLast(item => item.top <= scrollTop + height * 0.35)?.page ?? 1;
  const anchor = pages.findLast(item => item.top <= scrollTop + 1);
  const pos = anchor && anchor.height > 0
    ? Number((anchor.page + Math.min(0.999, Math.max(0, (scrollTop - anchor.top) / anchor.height))).toFixed(4))
    : page;
  return { page, pos };
}

function stored(name: string) {
  try { return readStorage('local', name); }
  catch { return undefined; }
}

function nextTimestamp(now: number, previous?: string) {
  const prior = Date.parse(previous ?? '');
  return new Date(prior >= now ? prior + 1 : now).toISOString();
}

export function openReading(
  session: Pick<ReturnType<typeof openFixtureLibrary>, 'signal' | 'flushNotes'>, device: string, getNotes: () => Notes | undefined,
) {
  if (typeof session.flushNotes !== 'function') throw new Error('Reading requires a fixture session');
  const { signal } = session;
  signal.throwIfAborted();
  let pending: Position & { at: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let synced: { generation: AbortController; rows: Reading; checkedAt: number } | undefined;
  let migration: Reading | undefined;

  if (stored(readingKey) === null) {
    const legacy = stored(legacyKey);
    if (isRecord(legacy)) {
      const recent = stored('scholar_recent_reads');
      const opened = new Map<string, number>();
      if (Array.isArray(recent)) {
        for (const row of recent as unknown[]) {
          if (isRecord(row) && typeof row.id === 'string' && typeof row.t === 'number') opened.set(row.id, row.t);
        }
      }
      const migrated = Object.fromEntries(Object.entries(legacy).flatMap(([id, pos]) => {
        if (typeof pos !== 'number' || pos <= 0) return [];
        const at = new Date(opened.get(id) ?? 0).toISOString();
        return [[id, { pos, pages: 0, at, dev: device }]];
      }));
      migration = migrated;
      void withStorageLock(readingKey, { signal }, () => {
        if (stored(readingKey) === null) writeStorage('local', readingKey, migrated);
        migration = undefined;
      }).catch(() => undefined);
    }
  }

  function localReading(): Reading {
    if (signal.aborted) return {};
    const value = stored(readingKey);
    if (value === null && migration) return { ...migration };
    if (!isRecord(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((pair): pair is [string, Entry] => {
      const [, entry] = pair;
      return isReadingEntry(entry) && entry.pos !== undefined && entry.pages !== undefined && entry.dev !== undefined
        && entry.at !== undefined && Number.isFinite(Date.parse(entry.at));
    }));
  }

  function unlockedNotes() {
    const notes = signal.aborted ? undefined : getNotes();
    return notes && !notes.vault.generation.signal.aborted ? notes : undefined;
  }

  function ownsVault(generation: AbortController | undefined) {
    return !signal.aborted && unlockedNotes()?.vault.generation === generation;
  }

  function reading(local: Reading): Reading {
    const notes = unlockedNotes();
    const indexRows = notes?.index.reading;
    const rows = synced && synced.generation === notes?.vault.generation
      ? mergeTimedRows(synced.rows, indexRows, 'at') : indexRows;
    return mergeTimedRows(local, rows, 'at');
  }

  async function flushReaderPosition() {
    clearTimeout(timer);
    const captured = pending;
    pending = undefined;
    if (signal.aborted) return;
    await withStorageLock(readingKey, { signal }, () => {
      if (!captured) return;
      const { paperId, pos, pages, at } = captured;
      const local = localReading();
      const entry = { pos, pages, at: nextTimestamp(at, local[paperId]?.at), dev: device };
      writeStorage('local', readingKey, { ...local, [paperId]: entry });
    });
  }

  function recordPosition({ paperId, pos, pages }: Position) {
    if (signal.aborted) return;
    if (pending && pending.paperId !== paperId) void flushReaderPosition().catch(() => undefined);
    pending = { paperId, pos, pages, at: Date.now() };
    clearTimeout(timer);
    timer = setTimeout(() => { void flushReaderPosition().catch(() => undefined); }, 400);
  }

  function activeNotes() {
    const notes = unlockedNotes();
    if (!notes) return;
    const { generation } = notes.vault;
    if (synced?.generation !== generation) {
      synced = { generation, rows: notes.index.reading ?? {}, checkedAt: -Infinity };
      generation.signal.addEventListener('abort', () => {
        if (synced?.generation === generation) synced = undefined;
      }, { once: true, signal });
    }
    return { notes, snapshot: synced };
  }

  async function flushReading() {
    const active = activeNotes();
    await flushReaderPosition();
    if (!active) return;
    const { notes, snapshot } = active;
    if (!ownsVault(snapshot.generation)) return;
    const local = Object.fromEntries(Object.entries(localReading()).filter(([id]) => isPaperId(id)));
    if (Object.keys(local).length) {
      const index = await notes.updateIndex(current => {
        if (!ownsVault(snapshot.generation)) return current;
        const rows = mergeTimedRows(current.reading, local, 'at');
        return Object.entries(rows).some(([id, entry]) => entry !== current.reading?.[id])
          ? { ...current, reading: rows } : current;
      });
      if (!ownsVault(snapshot.generation)) return;
      snapshot.rows = mergeTimedRows(snapshot.rows, index.reading, 'at');
    }
    const acknowledged = await session.flushNotes(notes.vault);
    if (acknowledged && ownsVault(snapshot.generation)) {
      snapshot.rows = mergeTimedRows(acknowledged.reading, snapshot.rows, 'at');
    }
  }

  async function readLatestIndex({ notes, snapshot }: NonNullable<ReturnType<typeof activeNotes>>) {
    snapshot.checkedAt = Date.now();
    const index = await notes.readIndex();
    if (ownsVault(snapshot.generation)) {
      snapshot.rows = mergeTimedRows(snapshot.rows, index.reading, 'at');
    }
  }

  async function refreshNotesIndex() {
    const active = activeNotes();
    if (active && Date.now() - active.snapshot.checkedAt >= indexRefreshInterval) await readLatestIndex(active);
  }

  async function dismissReading(paperId: string) {
    const generation = unlockedNotes()?.vault.generation;
    await flushReaderPosition();
    if (!ownsVault(generation)) return;
    const dismissed = await withStorageLock(readingKey, { signal }, () => {
      if (!ownsVault(generation)) return;
      const local = localReading();
      const entry = reading(local)[paperId];
      if (entry?.pos === undefined || entry.done) return;
      const at = nextTimestamp(Date.now(), entry.at);
      const dismissed = { pos: entry.pos, pages: entry.pages ?? 0, done: true, at, dev: device };
      writeStorage('local', readingKey, { ...local, [paperId]: dismissed });
      return dismissed;
    });
    if (!dismissed || !ownsVault(generation)) return;
    void flushReading().catch(() => undefined);
    return async () => {
      if (!ownsVault(generation)) return false;
      const active = activeNotes();
      try {
        if (active) await readLatestIndex(active);
        await flushReaderPosition();
        const restored = await withStorageLock(readingKey, { signal }, () => {
          if (!ownsVault(generation)) return false;
          const { pos, pages, at } = dismissed;
          const local = localReading();
          const current = reading(local)[paperId];
          if (current?.at !== at || current.dev !== device || !current.done || current.pos !== pos || current.pages !== pages) return false;
          // Advancing only the dismissal's clock lets newer positions win during the pinned merge.
          const restored = { pos, pages, at: new Date(Date.parse(at) + 1).toISOString(), dev: device };
          writeStorage('local', readingKey, { ...local, [paperId]: restored });
          return true;
        });
        if (restored && ownsVault(generation)) void flushReading().catch(() => undefined);
        return restored;
      } catch { return false; }
    };
  }

  document.addEventListener('visibilitychange', () => {
    const work = document.visibilityState === 'hidden' ? flushReading() : refreshNotesIndex();
    void work.catch(() => undefined);
  }, { signal });
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    pending = undefined;
    synced = undefined;
    migration = undefined;
  }, { once: true });

  function savedReaderPage(paperId: string) {
    if (signal.aborted) return 1;
    const pos = reading(localReading())[paperId]?.pos;
    if (pos) return pos;
    const legacy = stored(legacyKey);
    const page = isRecord(legacy) && Object.hasOwn(legacy, paperId) ? legacy[paperId] : undefined;
    return typeof page === 'number' && page > 0 ? page : 1;
  }

  return {
    recordPosition, flushReaderPosition, localReading, flushReading, refreshNotesIndex, dismissReading, savedReaderPage,
    reading: () => reading(localReading()),
    async openPaper(paperId: string) {
      await flushReaderPosition();
      return savedReaderPage(paperId);
    },
  };
}
