import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readNotesIndex, type NotesIndex } from '../../src/data/formats/notes';
import type { NotesVault } from '../../src/data/notes-sync';
import { openReading, readerPosition } from '../../src/data/reading';
import { readStorage, withStorageLock, writeStorage } from '../../src/platform/storage';

const fixtureKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
const clock = '2001-03-03T00:00:00.000Z';
const readingKey = 'scholar_reading_v1';
const position = { paperId: 'paper-a', pos: 2.4, pages: 3 };
const saved = { pos: 2.4, pages: 3, at: clock, dev: 'Mac' };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(clock));
  const storage = new Map<string, string>();
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => storage.set(name, value),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function fixture(withNotes = false) {
  const controller = new AbortController();
  const flushNotes = vi.fn<(_: NotesVault) => Promise<NotesIndex | undefined>>().mockResolvedValue(undefined);
  const unlockedIndex: NotesIndex = { v: 1, papers: { 'paper-z': { h: 1 } } };
  let index = unlockedIndex;
  const generation = new AbortController();
  const notes = {
    vault: { key: fixtureKey, meta: { salt: 'fixture' }, generation },
    index: unlockedIndex,
    readIndex: vi.fn(() => Promise.resolve(index)),
    updateIndex: vi.fn((update: (current: NotesIndex) => NotesIndex) => Promise.resolve(index = readNotesIndex(update(index)))),
  };
  const reading = openReading({ signal: controller.signal, flushNotes }, 'Mac', () => withNotes ? notes : undefined);
  return { reading, controller, flushNotes, notes, setIndex: (next: NotesIndex) => { index = next; } };
}

test('tracks the visible page separately from the saved fractional offset', () => {
  expect(readerPosition(1400, 1900, [
    { page: 1, top: 0, height: 1000 },
    { page: 2, top: 1000, height: 1000 },
    { page: 3, top: 2000, height: 1000 },
  ])).toEqual({ page: 3, pos: 2.4 });
});

test('migrates saved pages with the last open time and an epoch fallback', async () => {
  writeStorage('local', 'scholar_reader_pos_v1', { 'paper-a': 3, 'paper-b': 2, 'paper-c': 0 });
  writeStorage('local', 'scholar_recent_reads', [{ id: 'paper-a', t: Date.parse(clock) }]);

  const { reading } = fixture();
  const migrated = {
    'paper-a': { pos: 3, pages: 0, at: clock, dev: 'Mac' },
    'paper-b': { pos: 2, pages: 0, at: '1970-01-01T00:00:00.000Z', dev: 'Mac' },
  };
  expect(reading.localReading()).toEqual(migrated);
  await reading.flushReaderPosition();
  expect(readStorage('local', readingKey)).toEqual(migrated);
});

test('an existing empty reading map prevents legacy migration', () => {
  writeStorage('local', 'scholar_reader_pos_v1', { 'paper-a': 3 });
  writeStorage('local', readingKey, {});

  expect(fixture().reading.localReading()).toEqual({});
  expect(readStorage('local', readingKey)).toEqual({});
});

test('switching to a paper with no PDF preserves the preceding paper at 2.4', async () => {
  const { reading } = fixture();
  reading.recordPosition(position);
  expect(await reading.openPaper('paper-b')).toBe(1);
  expect(reading.savedReaderPage('paper-a')).toBe(2.4);
  await vi.advanceTimersByTimeAsync(400);
  expect(reading.localReading()).toEqual({ 'paper-a': saved });
});

test('a new paper scroll flushes the preceding paper before replacing its pending position', async () => {
  const { reading } = fixture();
  reading.recordPosition(position);
  reading.recordPosition({ paperId: 'paper-b', pages: 5, pos: 3.1 });
  await reading.flushReaderPosition();

  expect(reading.localReading()).toEqual({ 'paper-a': saved, 'paper-b': { ...saved, pages: 5, pos: 3.1 } });
});

test('closing batches scrolls into one unlocked index flush', async () => {
  const { reading, notes, flushNotes } = fixture(true);
  reading.recordPosition({ ...position, pos: 2.1 });
  vi.advanceTimersByTime(100);
  reading.recordPosition({ ...position, pos: 2.2 });
  vi.advanceTimersByTime(400);
  await reading.flushReaderPosition();
  expect(reading.savedReaderPage('paper-a')).toBe(2.2);
  reading.recordPosition(position);
  expect(notes.updateIndex).not.toHaveBeenCalled();
  expect(flushNotes).not.toHaveBeenCalled();

  await reading.flushReading();
  expect(await notes.readIndex()).toEqual({
    v: 1, papers: { 'paper-z': { h: 1 } }, reading: { 'paper-a': { ...saved, at: '2001-03-03T00:00:00.500Z' } },
  });
  expect(flushNotes).toHaveBeenCalledExactlyOnceWith(notes.vault);
});

test('hiding flushes the captured position before the timer fires', async () => {
  const { reading, flushNotes } = fixture(true);
  reading.recordPosition(position);
  Object.assign(document, { visibilityState: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.waitFor(() => { expect(flushNotes).toHaveBeenCalledTimes(1); });

  expect(reading.localReading()).toEqual({ 'paper-a': saved });
});

test('closing with locked notes saves the position locally', async () => {
  const { reading, flushNotes } = fixture();
  reading.recordPosition(position);

  await reading.flushReading();
  expect(reading.savedReaderPage('paper-a')).toBe(2.4);
  expect(flushNotes).not.toHaveBeenCalled();
});

test('an ended library session drops its pending position', () => {
  const { reading, controller } = fixture();
  reading.recordPosition(position);
  controller.abort();
  vi.advanceTimersByTime(400);

  expect(readStorage('local', readingKey)).toBeNull();
});

test('Undo removes only the dismissal that still owns the entry', async () => {
  const { reading } = fixture();
  reading.recordPosition(position);
  vi.advanceTimersByTime(400);
  const undo = await reading.dismissReading('paper-a');
  expect(reading.localReading()['paper-a']).toMatchObject({ done: true, pos: 2.4 });

  expect(await undo?.()).toBe(true);
  expect(reading.localReading()['paper-a']).not.toHaveProperty('done');
  expect(reading.savedReaderPage('paper-a')).toBe(2.4);
  expect(await undo?.()).toBe(false);
});

test('a later position from another device survives Undo of a dismissal', async () => {
  const { reading, setIndex } = fixture(true);
  reading.recordPosition(position);
  vi.advanceTimersByTime(400);
  const undo = await reading.dismissReading('paper-a');
  const remote = { ...saved, pos: 3, at: '2001-03-03T00:00:01.000Z', dev: 'iPad' };
  setIndex({ v: 1, papers: {}, reading: { 'paper-a': remote } });

  expect(await undo?.()).toBe(false);
  expect(reading.savedReaderPage('paper-a')).toBe(3);
});

test('returning refreshes the index once per minute and restores the newest passage', async () => {
  const { reading, notes, setIndex } = fixture(true);
  await reading.refreshNotesIndex();
  setIndex({ v: 1, papers: {}, reading: { 'paper-a': saved } });
  vi.advanceTimersByTime(59_999);
  await reading.refreshNotesIndex();
  expect(reading.savedReaderPage('paper-a')).toBe(1);
  expect(notes.readIndex).toHaveBeenCalledTimes(1);

  vi.advanceTimersByTime(1);
  await reading.refreshNotesIndex();
  expect(reading.savedReaderPage('paper-a')).toBe(2.4);
});

test('inspection cannot open writable reading commands', () => {
  const inspection = { signal: new AbortController().signal };
  // @ts-expect-error Inspection has no fixture writer.
  expect(() => openReading(inspection, 'Mac', () => undefined)).toThrow('Reading requires a fixture session');
});

test('local positions keep catalogue IDs that cannot sync and skip malformed entries', async () => {
  writeStorage('local', readingKey, { 'paper/b': saved, broken: { ...saved, pages: 'bad' } });
  const { reading, notes } = fixture(true);
  expect(reading.savedReaderPage('paper/b')).toBe(2.4);

  reading.recordPosition(position);
  await reading.flushReading();

  expect(reading.localReading()).toEqual({ 'paper/b': saved, 'paper-a': saved });
  expect((await notes.readIndex()).reading).toEqual({ 'paper-a': saved });
});

test('resumes from the validated index as soon as the vault unlocks', () => {
  const { reading, notes } = fixture(true);
  notes.index.reading = { 'paper-a': { ...saved, pos: 7, pages: 9 } };

  expect(reading.savedReaderPage('paper-a')).toBe(7);
});

test('resumes at the newer position acknowledged by the writer', async () => {
  const { reading, flushNotes } = fixture(true);
  flushNotes.mockResolvedValue({
    v: 1, papers: {}, reading: { 'paper-a': { ...saved, pos: 7, pages: 9, at: '2001-03-03T00:00:01.000Z' } },
  });
  reading.recordPosition(position);
  await reading.flushReading();

  expect(reading.savedReaderPage('paper-a')).toBe(7);
});

test.each(['before click', 'during index read'])('Undo keeps a dismissal when the vault changes %s', async (when) => {
  const { reading, notes } = fixture(true);
  writeStorage('local', readingKey, { 'paper-a': saved });
  const undo = await reading.dismissReading('paper-a');
  const replaceVault = () => {
    notes.vault.generation.abort();
    notes.vault = { ...notes.vault, generation: new AbortController() };
  };
  if (when === 'before click') replaceVault();
  else notes.readIndex.mockImplementationOnce(() => {
    replaceVault();
    return Promise.resolve(notes.index);
  });

  expect(await undo?.()).toBe(false);
  expect(reading.localReading()['paper-a']?.done).toBe(true);
});

test('Undo keeps the dismissal if it cannot read the unlocked index', async () => {
  const { reading, notes } = fixture(true);
  writeStorage('local', readingKey, { 'paper-a': saved });
  const undo = await reading.dismissReading('paper-a');
  notes.readIndex.mockRejectedValueOnce(new Error('Offline'));

  expect(await undo?.()).toBe(false);
  expect(reading.localReading()['paper-a']?.done).toBe(true);
});

test('a position save waits for another tab and retains its separate position', async () => {
  const { reading } = fixture();
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const other = withStorageLock(readingKey, {}, async () => {
    entered.resolve(undefined);
    await release.promise;
    writeStorage('local', readingKey, { 'paper-b': saved });
  });
  await entered.promise;
  reading.recordPosition(position);
  const saving = reading.flushReaderPosition();
  const whileLocked = readStorage('local', readingKey);
  release.resolve(undefined);
  await Promise.all([other, saving]);

  expect(whileLocked).toBeNull();
  expect(reading.localReading()).toEqual({ 'paper-a': saved, 'paper-b': saved });
});

test('hiding with an empty reading map still pushes pending notes', async () => {
  const { notes, flushNotes } = fixture(true);
  Object.assign(document, { visibilityState: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));

  await vi.waitFor(() => { expect(flushNotes).toHaveBeenCalledExactlyOnceWith(notes.vault); });
  expect(notes.updateIndex).not.toHaveBeenCalled();
});

test('scrolling supersedes a local dismissal dated ahead by another device', async () => {
  const { reading, notes } = fixture(true);
  notes.index.reading = {
    'paper-a': { ...saved, at: '2001-03-03T00:05:00.000Z', dev: 'iPad' },
  };
  await reading.refreshNotesIndex();
  await reading.dismissReading('paper-a');
  expect(reading.localReading()['paper-a']?.done).toBe(true);

  reading.recordPosition({ ...position, pos: 2.8 });
  await reading.flushReading();

  expect(reading.reading()['paper-a']).toMatchObject({ pos: 2.8, at: '2001-03-03T00:05:00.002Z' });
  expect(reading.reading()['paper-a']).not.toHaveProperty('done');

  reading.recordPosition({ ...position, pos: 2.9 });
  await reading.flushReading();
  expect(reading.savedReaderPage('paper-a')).toBe(2.9);
});
