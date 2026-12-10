import { expect, test, vi } from 'vitest';
import { loadCatalog } from '../../src/data/catalog';
import { fixtureGit } from '../../src/data/fixture-git';
import { hex } from '../../src/data/git-blob';
import type { GitHubRequest } from '../../src/data/github';
import { openFixtureLibrary } from '../../src/data/library';
import { loadPaperMedia } from '../../src/data/media';
import example from '../media/example.json';

const paper = 'example-paper-amber';
const detailPath = `media/papers/${paper}.json`;
const { figure, video } = example.index.papers[paper];

test('pins fixture metadata and releases verified previews when the view or session ends', async () => {
  const [thumb, poster] = await Promise.all(['figure-thumb.webp', 'poster.webp'].map(async name => {
    const response = await fetch(`/fixtures/media/${name}`);
    expect(response.ok).toBe(true);
    return `thumbs/${hex(new Uint8Array(await crypto.subtle.digest('SHA-256', await response.arrayBuffer())))}.webp`;
  }));
  const send = vi.fn<GitHubRequest>(fixtureGit({
    'papers_database.csv': 'id,title,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url\n'
      + `${paper},Folding paper moons,,,,,,\n`,
    'papers_state.csv': 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed\n',
    'interests_database.csv': 'interest_name,status\n',
    'media/index.json': JSON.stringify({ schema: 1, papers: {
      [paper]: { figure: { ...figure, thumb } },
      'example-demo': { figure: { ...figure, thumb }, video: { ...video, poster } },
    } }),
  }));
  const reader = openFixtureLibrary(send);
  const { head } = await loadCatalog(reader);
  const media = await loadPaperMedia(reader, head, 'fixture');
  const contents = send.mock.calls.map(([url]) => url).filter(url => url.includes('/contents/media/'))
    .map(url => url.split('/contents/')[1]);

  expect(contents).toEqual([`media/index.json?ref=${head}`]);
  expect(media.lead('example-absent')).toBeUndefined();
  expect(media.lead(paper)?.figure?.src).toBe('/fixtures/media/figure.webp');
  expect(media.lead('example-demo')?.video?.src).toBe('/fixtures/media/demo.webm');
  for (const [id, expected] of [[paper, thumb], ['example-demo', poster]] as const) {
    const view = new AbortController();
    const url = await media.readPreviewUrl(id, view.signal);
    if (!url) throw new Error('Expected a synthetic preview');
    const image = await fetch(url);
    expect(image.headers.get('content-type')).toBe('image/webp');
    expect(`thumbs/${hex(new Uint8Array(await crypto.subtle.digest('SHA-256', await image.arrayBuffer())))}.webp`).toBe(expected);
    if (id === paper) {
      view.abort();
      await expect(fetch(url)).rejects.toThrow();
    } else {
      await reader.lock();
      await expect(fetch(url)).rejects.toThrow();
    }
  }
});

test('reads only the opened paper’s detail at the original head', async () => {
  const send = vi.fn<GitHubRequest>(fixtureGit({ [detailPath]: JSON.stringify(example.detail) }));
  const reader = openFixtureLibrary(send);
  const head = await reader.head();
  const media = await loadPaperMedia(reader, head, 'fixture');
  const detail = await media.readFigures(paper, reader.signal);
  expect(detail.map(({ n, caption }) => ({ n, caption }))).toEqual(example.detail.figures.map(({ n, caption }) => ({ n, caption })));
  const paths = send.mock.calls.map(([url]) => url.split('/contents/')[1]).filter(Boolean);
  expect(paths).toEqual([`media/index.json?ref=${head}`, `${detailPath}?ref=${head}`]);
});

test.each(['paper switch', 'session teardown'])('discards a late figure after %s', async change => {
  const requested = Promise.withResolvers<undefined>();
  const reply = Promise.withResolvers<undefined>();
  const send = fixtureGit({ [detailPath]: JSON.stringify(example.detail) });
  const reader = openFixtureLibrary(async (url, init) => {
    if (url.includes(`/contents/${detailPath}?`)) {
      requested.resolve(undefined);
      await reply.promise;
    }
    return send(url, init);
  });
  const media = await loadPaperMedia(reader, await reader.head(), 'fixture');
  const paperView = new AbortController();
  const pending = media.readFigures(paper, paperView.signal);
  await requested.promise;
  if (change === 'paper switch') paperView.abort();
  else await reader.signOut();
  reply.resolve(undefined);
  await expect(pending).rejects.toThrow();
});
