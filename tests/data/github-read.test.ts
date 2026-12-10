import { describe, expect, it, vi } from 'vitest';
import { githubReader } from '../../src/data/github';

const repo = 'example-owner/fixture-library';
const base = `https://api.github.com/repos/${repo}`;
const head = 'a'.repeat(40);
const path = 'papers_database.csv';
const sha = 'c1b0730e0133447badcfd47fd144e254807b06e1';
const info = { type: 'file', path, sha, size: 1, encoding: 'none', content: '' };

function reader(...responses: Response[]) {
  const send = vi.fn((url: string, init?: RequestInit) => {
    const response = responses.shift();
    if (!response) throw new Error(`Unexpected ${init?.method ?? 'GET'} ${url}`);
    return Promise.resolve(response);
  });
  return { ...githubReader(send, repo, 'main', new AbortController().signal, 'example_token'), send };
}

const notFound = () => new Response(null, { status: 404 });
const repository = () => Response.json({ full_name: repo, private: true });

describe('GitHub reads', () => {
  it('returns the checked branch commit', async () => {
    const git = reader(repository(), Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha: head } }));
    expect(await git.head()).toBe(head);
    expect(git.send.mock.calls.map(([url]) => url)).toEqual([base, `${base}/git/ref/heads/main`]);
  });

  it.each([
    ['a different branch', 'refs/heads/other', 'commit', head],
    ['a non-commit', 'refs/heads/main', 'tree', head],
    ['a malformed SHA', 'refs/heads/main', 'commit', 'invalid'],
  ])('rejects a reference to %s', async (_case, ref, type, sha) => {
    const git = reader(repository(), Response.json({ ref, object: { type, sha } }));
    await expect(git.head()).rejects.toThrow('branch reference');
  });

  it('reads the raw blob by SHA when Contents has no inline bytes', async () => {
    const git = reader(Response.json(info), new Response('x'));
    expect(await git.readAt(head, path)).toEqual({ sha, bytes: new Uint8Array([120]), text: 'x' });
    expect(git.send.mock.calls.map(([url]) => url)).toEqual([
      `${base}/contents/${path}?ref=${head}`, `${base}/git/blobs/${sha}`,
    ]);
    expect(new Headers(git.send.mock.calls[1]?.[1]?.headers).get('Accept')).toBe('application/vnd.github.raw+json');
  });

  it('preserves binary upload bytes', async () => {
    const path = `annotations/uploads/${'1'.repeat(32)}/up-${'2'.repeat(12)}/${'3'.repeat(32)}.bin`;
    const bytes = new Uint8Array([255, 0]);
    const sha = '5d983463ed9b1bcb008a040949025e83abf576d1';
    const git = reader(Response.json({ ...info, path, sha, size: bytes.length }), new Response(bytes));
    expect(await git.readAt(head, path)).toEqual({ sha, bytes });
  });

  it('returns verified empty bytes for a present optional file', async () => {
    const path = 'papers_state.csv';
    const sha = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';
    const git = reader(Response.json({ ...info, path, sha, size: 0 }), new Response(''));
    expect(await git.readAt(head, path)).toEqual({ sha, bytes: new Uint8Array(), text: '' });
  });

  it.each([
    ['directory', { type: 'dir' }],
    ['wrong path', { path: 'interests_database.csv' }],
    ['invalid SHA', { sha: 'wrong' }],
    ['negative size', { size: -1 }],
    ['size over the path cap', { size: 16 * 1024 * 1024 + 1 }],
  ])('rejects Contents metadata with %s before downloading', async (_case, invalid) => {
    const git = reader(Response.json({ ...info, ...invalid }));
    await expect(git.readAt(head, path)).rejects.toThrow('Contents metadata');
    expect(git.send).toHaveBeenCalledTimes(1);
  });

  it.each(['', 'xx'])('rejects a blob with the wrong length (%j)', async (blob) => {
    const git = reader(Response.json(info), new Response(blob));
    await expect(git.readAt(head, path)).rejects.toThrow('size');
  });

  it('rejects wrong bytes of the correct length', async () => {
    const git = reader(Response.json(info), new Response('y'));
    await expect(git.readAt(head, path)).rejects.toThrow('blob SHA');
  });

  it('rejects a missing blob for an optional file', async () => {
    const path = 'papers_state.csv';
    const git = reader(Response.json({ ...info, path }), notFound());
    await expect(git.readAt(head, path)).rejects.toThrow('404');
  });

  it('rejects verified bytes that are malformed UTF-8 for a text file', async () => {
    const git = reader(
      Response.json({ ...info, sha: 'ce542efaa5124a0437f0c4db329d7ec4b7ba70a7' }),
      new Response(new Uint8Array([255])),
    );
    await expect(git.readAt(head, path)).rejects.toThrow(TypeError);
  });

  it('reports a missing required file as a failure', async () => {
    const git = reader(notFound());
    await expect(git.readAt(head, path)).rejects.toThrow('required file');
  });

  it.each([
    [401, '', {}, 'refused'],
    [403, 'Resource not accessible by personal access token', {}, 'refused'],
    [403, 'Resource not accessible by personal access token', { 'Retry-After': '30' }, 'retry'],
    [403, 'Secondary rate limit', {}, 'retry'],
    [403, 'Forbidden', {}, 'retry'],
    [429, '', {}, 'retry'],
    [503, '', {}, 'retry'],
  ])('classifies read failure %i %s (%j) as %s', async (status, message, headers, outcome) => {
    const git = reader(Response.json({ message }, { status, headers }));
    await expect(git.readAt(head, path)).rejects.toMatchObject({ status, outcome });
  });

  it('reports optional absence after verifying access to the same pinned commit', async () => {
    const git = reader(notFound(), repository(), Response.json({ sha: head }));
    expect(await git.readAt(head, 'papers_state.csv')).toBeNull();
    expect(git.send.mock.calls.map(([url]) => url)).toEqual([
      `${base}/contents/papers_state.csv?ref=${head}`, base, `${base}/git/commits/${head}`,
    ]);
  });

  it('rejects an optional 404 when Contents permission is lost but metadata is still readable', async () => {
    const git = reader(notFound(), repository(), Response.json({ message: 'Resource not accessible by personal access token' }, { status: 403 }));
    await expect(git.readAt(head, 'papers_state.csv')).rejects.toMatchObject({ status: 403, outcome: 'refused' });
  });

  it('rejects a 404 for an unavailable commit', async () => {
    const git = reader(notFound(), repository(), notFound());
    await expect(git.readAt(head, 'papers_state.csv')).rejects.toThrow('404');
  });

  it('rejects an optional 404 when the repository probe names another repository', async () => {
    const git = reader(notFound(), Response.json({ full_name: 'example-owner/unrelated', private: true }));
    await expect(git.readAt(head, 'papers_state.csv')).rejects.toThrow('repository');
  });
});
