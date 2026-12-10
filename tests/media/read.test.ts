import { expect, test, vi } from 'vitest';
import { fixtureGit } from '../../src/data/fixture-git';
import { githubReader, type GitHubRequest } from '../../src/data/github';
import { readMediaIndex, readPaperFigures } from '../../src/data/media';
import example from './example.json';

const head = 'initial-commit';
const paperId = 'example-paper-amber';
const indexPath = 'media/index.json';
const detailPath = 'media/papers/example-paper-amber.json';
const { figure, video } = example.index.papers[paperId];

test('reads only pinned media metadata through the authenticated data reader', async () => {
  const send = vi.fn<GitHubRequest>(fixtureGit({
    [indexPath]: JSON.stringify(example.index),
    [detailPath]: JSON.stringify(example.detail),
  }));
  const reader = githubReader(send, 'example-owner/fixture-library', 'main', new AbortController().signal, 'example-key');
  const pinned = await reader.head();
  const readDataAt = (path: string, head: string) => reader.readAt(head, path).then(file => file?.bytes ?? null);

  expect(await readMediaIndex(readDataAt, pinned)).toEqual(example.index.papers);
  expect(await readPaperFigures(readDataAt, pinned, paperId)).toEqual(example.detail.figures);
  expect(await readPaperFigures(readDataAt, pinned, 'example-absent')).toEqual([]);
  for (const path of ['media/Index.json', 'media/papers/up-example.json', 'media/papers/other/example.json',
    'media/papers/a..b.json', 'media/papers/example%2fother.json', 'media/papers/.example.json', figure.thumb]) {
    await expect(reader.readAt(pinned, path)).rejects.toThrow('Invalid GitHub file path');
  }
  expect(send.mock.calls.map(([url]) => new URL(url)).filter(url => url.pathname.includes('/contents/'))
    .map(url => url.pathname.replace(/^.*\/contents\//, '') + url.search)).toEqual([
    `${indexPath}?ref=${pinned}`, `${detailPath}?ref=${pinned}`, `media/papers/example-absent.json?ref=${pinned}`,
  ]);
});

function bytes(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value));
}

test('loads only the index at the library head and keeps the direct video source', async () => {
  const readDataAt = vi.fn().mockResolvedValue(bytes(example.index));

  expect(await readMediaIndex(readDataAt, head)).toEqual(example.index.papers);
  expect(readDataAt.mock.calls).toEqual([[indexPath, head]]);
});

test('opens only the requested detail at the captured head with full captions in document order', async () => {
  let branch = head;
  const readDataAt = vi.fn((path: string, ref = branch) => Promise.resolve(
    path === detailPath ? bytes(ref === head ? example.detail : { schema: 1, figures: [] }) : null,
  ));
  const capturedHead = branch;
  branch = 'later-commit';

  expect(await readPaperFigures(readDataAt, capturedHead, paperId)).toEqual(example.detail.figures);
  expect(readDataAt.mock.calls).toEqual([[detailPath, capturedHead]]);
});

const readers = [
  { path: indexPath, read: readMediaIndex, empty: {}, example: example.index },
  {
    path: detailPath,
    read: (readDataAt: Parameters<typeof readPaperFigures>[0], ref: string) =>
      readPaperFigures(readDataAt, ref, paperId),
    empty: [],
    example: example.detail,
  },
];

test.each(readers)('allows confirmed absence of $path in an older library', async ({ path, read, empty }) => {
  const readDataAt = vi.fn().mockResolvedValue(null);

  expect(await read(readDataAt, head)).toEqual(empty);
  expect(readDataAt.mock.calls).toEqual([[path, head]]);
});

test.each(readers)('ignores an unknown schema in $path', async ({ read, empty, example }) => {
  const readDataAt = vi.fn().mockResolvedValue(bytes({ ...example, schema: 2 }));

  expect(await read(readDataAt, head)).toEqual(empty);
});

test.each(readers)('propagates access loss masked by a 404 for $path', async ({ path, read }) => {
  const denied = Object.assign(new Error('Repository access lost'), { status: 404 });
  const readDataAt = vi.fn().mockRejectedValue(denied);

  await expect(read(readDataAt, head)).rejects.toBe(denied);
  expect(readDataAt.mock.calls).toEqual([[path, head]]);
});

test('keeps a valid paper beside a malformed index entry', async () => {
  const papers = { ...example.index.papers, 'example-paper-broken': { figure: null } };
  const readDataAt = vi.fn().mockResolvedValue(bytes({ schema: 1, papers }));

  expect(await readMediaIndex(readDataAt, head)).toEqual(example.index.papers);
});

test('accepts a completed miss in the index', async () => {
  const papers = { [paperId]: {} };
  const readDataAt = vi.fn().mockResolvedValue(bytes({ schema: 1, papers }));

  expect(await readMediaIndex(readDataAt, head)).toEqual(papers);
});

test.each([
  ['zero width', { ...figure, w: 0 }],
  ['negative height', { ...figure, h: -1 }],
  ['non-integer dimension', { ...figure, h: 2.5 }],
  ['unsafe image scheme', { ...figure, src: 'javascript:void(0)' }],
  ['image URL credentials', { ...figure, src: 'https://sample:fake@figures.example.invalid/3.png' }],
  ['thumbnail outside thumbs/', { ...figure, thumb: figure.thumb.replace('thumbs/', 'other/') }],
  ['invalid thumbnail digest', { ...figure, thumb: 'thumbs/sample.webp' }],
])('rejects a figure with %s', async (_name, invalidFigure) => {
  const papers = { [paperId]: { figure: invalidFigure } };
  const readDataAt = vi.fn().mockResolvedValue(bytes({ schema: 1, papers }));

  expect(await readMediaIndex(readDataAt, head)).toEqual({});
});

test('omits unsafe detail sources while keeping valid figures', async () => {
  const [main, other] = example.detail.figures;
  const figures = [{ ...main, src: '//figures.example.invalid/3.png' }, other];
  const readDataAt = vi.fn().mockResolvedValue(bytes({ schema: 1, figures }));

  expect(await readPaperFigures(readDataAt, head, paperId)).toEqual([other]);
});

test.each([
  ['unknown kind', { ...video, kind: 'other' }],
  ['unsafe file source', { ...video, src: 'data:video/mp4,fake' }],
  ['unsafe project page', { ...video, page: 'javascript:void(0)' }],
  ['poster outside thumbs/', { ...video, poster: video.poster.replace('thumbs/', '../') }],
  ['lookalike YouTube host', { ...video, kind: 'youtube', src: 'https://www.youtube.com.example.invalid/embed/AbCdeF_12-3' }],
])('rejects a video with %s', async (_name, invalidVideo) => {
  const papers = { [paperId]: { video: invalidVideo } };
  const readDataAt = vi.fn().mockResolvedValue(bytes({ schema: 1, papers }));

  expect(await readMediaIndex(readDataAt, head)).toEqual({});
});

test.each([
  'https://www.youtube.com/embed/AbCdeF_12-3',
  'https://youtu.be/AbCdeF_12-3',
  'https://www.youtube-nocookie.com/embed/AbCdeF_12-3?autoplay=1',
])('accepts only the no-cookie embed address, not %s', async (src) => {
  const readDataAt = vi.fn().mockResolvedValue(bytes({ schema: 1, papers: { [paperId]: { video: { ...video, kind: 'youtube', src } } } }));
  expect(await readMediaIndex(readDataAt, head)).toEqual({});
});

test('keeps the no-cookie embed address', async () => {
  const youtube = { ...video, kind: 'youtube', src: 'https://www.youtube-nocookie.com/embed/AbCdeF_12-3' };
  const readDataAt = vi.fn().mockResolvedValue(bytes({ schema: 1, papers: { [paperId]: { video: youtube } } }));
  expect(await readMediaIndex(readDataAt, head)).toEqual({ [paperId]: { video: youtube } });
});

test('ignores an upload ID in the index', async () => {
  const papers = { 'up-example': { figure } };
  const readDataAt = vi.fn().mockResolvedValue(bytes({ schema: 1, papers }));

  expect(await readMediaIndex(readDataAt, head)).toEqual({});
});

test.each(['up-example', '../example'])('makes no detail request for %s', async (id) => {
  const readDataAt = vi.fn().mockResolvedValue(null);

  expect(await readPaperFigures(readDataAt, head, id)).toEqual([]);
  expect(readDataAt).not.toHaveBeenCalled();
});
