import { assert, expect, test, vi } from 'vitest';
import { createActivity, noteAfter } from '../../src/data/activity';
import { fixtureGit } from '../../src/data/fixture-git';
import { githubReader, type GitHubRequest } from '../../src/data/github';

const path = 'activity.json';
const v1 = {
  format: 'scout-activity-v1', generated_at: '2001-02-03T00:00:00Z', window_days: 7,
  added: { total: 0, by_source: { quickread: 0, harvest: 0, survey: 0, manual: 0, unknown: 0 } },
  turned_away: { total: 0, no_match: 0, touches_only: 0 },
  examples: { added: [], turned_away: [] }, suggested: [], problems: { failed_passes: 0, waiting: 0 },
};
const v2 = {
  ...v1, format: 'scout-activity-v2',
  added: { total: 1, by_source: { ...v1.added.by_source, follow: 1 } },
  people: { suggested: [], checks: [{ key: 'ada-fold', name: 'Ada Fold', why: 'Needs identification' }] },
};

async function fixtureReader(content?: string | Uint8Array) {
  const git = fixtureGit(content === undefined ? {} : { [path]: content });
  const send = vi.fn<GitHubRequest>((url, init) => git(url, init));
  const signal = new AbortController().signal;
  const reader = { ...githubReader(send, 'example-owner/fixture-library', 'main', signal), signal };
  const head = await reader.head();
  send.mockClear();
  return { reader, head, send };
}

test('people-weekly-read shares one read on entering Interests and People and keeps the note in memory', async () => {
  const { reader, head, send } = await fixtureReader(JSON.stringify(v1));
  const activity = createActivity(reader, head);
  await Promise.resolve();
  expect(send).not.toHaveBeenCalled();

  const interests = activity.enter();
  const people = activity.enter();
  expect(activity.getState()).toEqual({ state: 'loading' });
  await Promise.all([interests, people]);
  expect(activity.getState()).toEqual({ state: 'ready', note: v1 });
  await activity.enter();

  const urls = send.mock.calls.map(([url]) => new URL(url));
  expect(urls.map(url => url.pathname)).toEqual([
    '/repos/example-owner/fixture-library/contents/activity.json',
    expect.stringMatching(/\/git\/blobs\/[a-f0-9]{40}$/),
  ]);
  expect(urls[0]?.searchParams.get('ref')).toBe(head);
  expect(send.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['GET', 'GET']);
});

test('people-identification supplies the validated v2 follow count and worker checks', async () => {
  const { reader, head } = await fixtureReader(JSON.stringify(v2));
  const activity = createActivity(reader, head);
  await activity.enter();
  const result = activity.getState();
  assert(result.state === 'ready' && result.note.format === 'scout-activity-v2');
  expect(result.note.added.by_source.follow).toBe(1);
  expect(result.note.people.checks.map(check => check.key)).toEqual(['ada-fold']);
});

test.each([
  ['confirmed absence', undefined, 'absent'],
  ['invalid UTF-8', Uint8Array.of(255), 'invalid'],
  ['invalid shape', '{}', 'invalid'],
] as const)('people-weekly-error distinguishes %s', async (_, content, state) => {
  const { reader, head } = await fixtureReader(content);
  const activity = createActivity(reader, head);
  await activity.enter();
  expect(activity.getState()).toEqual({ state });
});

test('people-weekly-error rejects an oversize note without downloading the blob', async () => {
  const { reader, head, send } = await fixtureReader(' '.repeat(64 * 1024 + 1));
  const activity = createActivity(reader, head);
  await activity.enter();
  expect(activity.getState()).toEqual({ state: 'invalid' });
  expect(send).toHaveBeenCalledTimes(1);
});

test('people-weekly-error waits for explicit Retry after a failed read', async () => {
  const { reader, head, send } = await fixtureReader(JSON.stringify(v1));
  send.mockResolvedValueOnce(new Response(null, { status: 503 }));
  const activity = createActivity(reader, head);
  await activity.enter();
  expect(activity.getState()).toEqual({ state: 'failed' });
  await activity.enter();
  expect(send).toHaveBeenCalledTimes(1);

  const retry = activity.retry();
  expect(activity.getState()).toEqual({ state: 'loading' });
  await retry;
  expect(activity.getState()).toEqual({ state: 'ready', note: v1 });
});

const firstHead = '1'.repeat(40);
const secondHead = '2'.repeat(40);
const file = { bytes: new TextEncoder().encode(JSON.stringify(v1)), sha: '3'.repeat(40) };

test('an accepted refresh offscreen clears the old note and defers the next read until entry', async () => {
  const readAt = vi.fn<ReturnType<typeof githubReader>['readAt']>()
    .mockResolvedValueOnce(file)
    .mockResolvedValueOnce({ ...file, bytes: new TextEncoder().encode('{}') });
  const activity = createActivity({ readAt, signal: new AbortController().signal }, firstHead);
  await activity.enter();
  await activity.refresh(secondHead, false);
  expect(activity.getState()).toEqual({ state: 'loading' });
  expect(readAt.mock.calls).toEqual([[firstHead, path]]);

  await activity.enter();
  expect(readAt.mock.calls).toEqual([[firstHead, path], [secondHead, path]]);
  expect(activity.getState()).toEqual({ state: 'invalid' });
});

test('a late success cannot replace the note outcome from an accepted refresh on screen', async () => {
  const old = Promise.withResolvers<typeof file>();
  const readAt = vi.fn<ReturnType<typeof githubReader>['readAt']>()
    .mockReturnValueOnce(old.promise).mockResolvedValueOnce(null);
  const activity = createActivity({ readAt, signal: new AbortController().signal }, firstHead);
  const pending = activity.enter();
  await Promise.resolve();
  await activity.refresh(secondHead, true);
  old.resolve(file);
  await pending;
  expect(activity.getState()).toEqual({ state: 'absent' });
});

test('lock or sign-out clears a ready note', async () => {
  const controller = new AbortController();
  const readAt = vi.fn<ReturnType<typeof githubReader>['readAt']>().mockResolvedValue(file);
  const activity = createActivity({ readAt, signal: controller.signal }, firstHead);
  const states: string[] = [];
  const unsubscribe = activity.subscribe(() => { states.push(activity.getState().state); });
  await activity.enter();
  controller.abort();
  expect(activity.getState()).toEqual({ state: 'loading' });
  expect(states).toEqual(['ready', 'loading']);
  unsubscribe();
});

test('lock or sign-out discards a late success and prevents new reads', async () => {
  const controller = new AbortController();
  const late = Promise.withResolvers<typeof file>();
  const readAt = vi.fn<ReturnType<typeof githubReader>['readAt']>().mockReturnValue(late.promise);
  const activity = createActivity({ readAt, signal: controller.signal }, firstHead);
  const pending = activity.enter();
  await Promise.resolve();
  controller.abort();
  late.resolve(file);
  await pending;
  await activity.enter();
  expect(activity.getState()).toEqual({ state: 'loading' });
  expect(readAt).toHaveBeenCalledTimes(1);
});

const followDay = '2001-02-03';
const nextMidnight = new Date(2001, 1, 4).getTime();

test.each([
  ['in the last second of the follow day', nextMidnight - 1000, nextMidnight, false],
  ['at midnight after the follow day', nextMidnight, nextMidnight, true],
  ['in the future', nextMidnight + 1000, nextMidnight, false],
] as const)('people-identification handles a note %s', (_, written, now, expected) => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    const generated_at = new Date(written).toISOString().replace('.000Z', 'Z');
    expect(noteAfter({ generated_at }, followDay)).toBe(expected);
  } finally {
    clock.mockRestore();
  }
});
