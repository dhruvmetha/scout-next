import { expect, test } from 'vitest';
import { fixtureGit } from '../../src/data/fixture-git';

const api = 'https://api.github.com/repos/synthetic/private-papers';

async function request(git: ReturnType<typeof fixtureGit>, path: string, method = 'GET', body?: object) {
  return git(api + path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
}

async function head(git: ReturnType<typeof fixtureGit>): Promise<string> {
  const ref: unknown = await (await request(git, '/git/ref/heads/main')).json();
  if (!ref || typeof ref !== 'object' || !('object' in ref) || !ref.object || typeof ref.object !== 'object'
    || !('sha' in ref.object) || typeof ref.object.sha !== 'string') throw new Error('Missing branch SHA');
  return ref.object.sha;
}

async function sha(response: Response): Promise<string> {
  const data: unknown = await response.json();
  if (!data || typeof data !== 'object' || !('sha' in data) || typeof data.sha !== 'string') throw new Error('Missing SHA');
  return data.sha;
}

async function treeAt(git: ReturnType<typeof fixtureGit>, commit: string): Promise<string> {
  const data: unknown = await (await request(git, '/git/commits/' + commit)).json();
  if (!data || typeof data !== 'object' || !('tree' in data)) throw new Error('Missing commit tree');
  return sha(Response.json(data.tree));
}

test('Contents reads keep their pinned bytes and trees preserve untouched paths', async () => {
  const git = fixtureGit({ 'note.txt': 'first', 'worker.txt': 'keep' });
  const initial = await head(git);
  const tree = await sha(await request(git, '/git/trees', 'POST', {
    base_tree: await treeAt(git, initial),
    tree: [{ path: 'note.txt', mode: '100644', type: 'blob', content: 'second' }],
  }));
  const next = await sha(await request(git, '/git/commits', 'POST', { tree, parents: [initial], message: 'Edit note' }));
  expect((await request(git, '/git/refs/heads/main', 'PATCH', { sha: next, force: false })).status).toBe(200);
  expect(await head(git)).toBe(next);
  await expect((await request(git, '/contents/note.txt?ref=' + initial)).json())
    .resolves.toMatchObject({ type: 'file', path: 'note.txt', size: 5, content: 'Zmlyc3Q=' });
  await expect((await request(git, '/contents/note.txt?ref=main')).json()).resolves.toMatchObject({ content: 'c2Vjb25k' });
  await expect((await request(git, '/contents/worker.txt?ref=' + next)).json()).resolves.toMatchObject({ content: 'a2VlcA==' });
  expect((await request(git, '/contents/note.txt?ref=unknown')).status).toBe(404);
});

test('an unknown base tree cannot produce a tree', async () => {
  const git = fixtureGit({});
  const initial = await head(git);
  expect((await request(git, '/git/trees', 'POST', { base_tree: 'f'.repeat(40), tree: [] })).status).toBe(422);
  expect(await head(git)).toBe(initial);
});

test('an unknown parent cannot produce a commit', async () => {
  const git = fixtureGit({});
  const initial = await head(git);
  expect((await request(git, '/git/commits', 'POST', {
    tree: await treeAt(git, initial), parents: ['f'.repeat(40)], message: 'Bad parent',
  })).status).toBe(422);
  expect(await head(git)).toBe(initial);
});

test('a forced ref update leaves the branch at its current tip', async () => {
  const git = fixtureGit({});
  const initial = await head(git);
  const next = await sha(await request(git, '/git/commits', 'POST', {
    tree: await treeAt(git, initial), parents: [initial], message: 'Forced save',
  }));
  expect((await request(git, '/git/refs/heads/main', 'PATCH', { sha: next, force: true })).status).toBe(422);
  expect(await head(git)).toBe(initial);
});

test('a stale ref update leaves the competing commit at the tip', async () => {
  const git = fixtureGit({});
  const initial = await head(git);
  const tree = await treeAt(git, initial);
  expect((await request(git, '/contents/worker.txt', 'PUT', {
    branch: 'main', message: 'Worker addition', content: 'a2VlcA==',
  })).status).toBe(201);
  const competing = await head(git);
  const stale = await sha(await request(git, '/git/commits', 'POST', { tree, parents: [initial], message: 'Stale save' }));
  expect((await request(git, '/git/refs/heads/main', 'PATCH', { sha: stale, force: false })).status).toBe(422);
  expect(await head(git)).toBe(competing);
});

test('blob SHA names the exact immutable binary bytes', async () => {
  const bytes = Uint8Array.of(0, 255, 128, 10);
  const git = fixtureGit({ 'sample.bin': bytes });
  bytes.fill(1);
  const hash = 'dd729764d359d78852d453b4508d1f127eb9c61a';
  await expect((await request(git, '/contents/sample.bin')).json()).resolves.toMatchObject({ sha: hash });
  const blob = await git(api + '/git/blobs/' + hash, { headers: { Accept: 'application/vnd.github.raw+json' } });
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(Uint8Array.of(0, 255, 128, 10));
  await expect((await request(git, '/git/blobs/' + hash)).json())
    .resolves.toMatchObject({ sha: hash, size: 4, encoding: 'base64', content: 'AP+ACg==' });
  const created = await request(git, '/git/blobs', 'POST', { content: 'AP+ACg==', encoding: 'base64' });
  expect(created.status).toBe(201);
  expect(await sha(created)).toBe(hash);
});

test('Contents creates a file once and acknowledges its exact bytes', async () => {
  const git = fixtureGit({});
  const path = '/contents/requests/new.json';
  const create = { message: 'Create request', branch: 'main', content: 'e30=' };
  const saved = await request(git, path, 'PUT', create);
  expect(saved.status).toBe(201);
  await expect(saved.json()).resolves.toMatchObject({
    content: { path: 'requests/new.json', sha: '9e26dfeeb6e641a33dae4961196235bdb965b21b' },
    commit: { sha: await head(git) },
  });
  const tip = await head(git);
  expect((await request(git, path, 'PUT', { ...create, content: 'eyJhIjoxfQ==' })).status).toBe(422);
  expect(await head(git)).toBe(tip);
});
