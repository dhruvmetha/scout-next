import { expect, test, vi } from 'vitest';
import { fixtureGit } from '../../src/data/fixture-git';
import { githubReader, type GitHubRequest } from '../../src/data/github';
import { writePinned, type PinnedOperation } from '../../src/data/pinned-write';

const repo = 'synthetic/private-papers';
const target = { repo, branch: 'main' };
const api = 'https://api.github.com/repos/' + repo;
const refRoute = '/git/refs/heads/main';
const paper = 'annotations/paper.json';
const index = 'annotations/_index.json';
const protectedPath = 'daily/current.json';

function history() {
  const git = fixtureGit({ [paper]: 'base', [index]: 'index', [protectedPath]: 'original' });
  const reader = githubReader(git, repo, target.branch, new AbortController().signal);
  const request = (route: string, method: string, body?: object) =>
    git(api + route, { method, ...(body && { body: JSON.stringify(body) }) });

  async function advance(files: Record<string, string>) {
    const parent = await reader.head();
    const tree = await sha(await request('/git/trees', 'POST', {
      base_tree: await treeAt(parent),
      tree: Object.entries(files).map(([path, content]) => ({ path, content, type: 'blob', mode: '100644' })),
    }));
    const commit = await sha(await request('/git/commits', 'POST', { tree, parents: [parent], message: 'Competing edit' }));
    expect((await request(refRoute, 'PATCH', { sha: commit, force: false })).status).toBe(200);
    return commit;
  }

  async function treeAt(commit: string) {
    const data: unknown = await (await request('/git/commits/' + commit, 'GET')).json();
    if (!data || typeof data !== 'object' || !('tree' in data)) throw new Error('Missing tree');
    return sha(Response.json(data.tree));
  }

  async function sha(response: Response) {
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object' || !('sha' in data) || typeof data.sha !== 'string') throw new Error('Missing SHA');
    return data.sha;
  }

  return { git, reader, advance, treeAt };
}

function edit() {
  const session = new AbortController();
  const operation = {
    target, signal: session.signal, message: 'Synthetic save', maxAttempts: 2,
    checkOwnership: vi.fn<() => void>(),
    acknowledge: vi.fn(),
    baseline: 'base', local: 'base+mine',
    async merge(read, baseline, local) {
      const note = await read(paper);
      const counts = await read(index);
      if (!note?.text || !counts?.text) throw new Error('Invalid merge input');
      const delta = local.slice(baseline.length);
      return [
        { path: paper, content: note.text.endsWith(delta) ? note.text : note.text + delta },
        { path: index, content: counts.text + '+mine' },
      ];
    },
    async confirms(read, files) {
      const matches = await Promise.all(files.map(async ({ path, content }) => (await read(path))?.text === content));
      return matches.every(Boolean);
    },
  } satisfies PinnedOperation<string, string>;
  return { operation, session };
}

test.each([
  [paper, 'before'], [paper, 'after'], [index, 'before'], [index, 'after'],
])('pins every merge input when the branch moves at %s (%s)', async (path, when) => {
  const { git, reader, advance, treeAt } = history();
  const { operation } = edit();
  const initial = await reader.head();
  let competitor: string | undefined;
  let captured = '';
  const reads: { head: string; path: string; ref: string | null }[] = [];
  const writes: { route: string; body: unknown }[] = [];
  const save = {
    ...operation,
    merge: (read: Parameters<typeof operation.merge>[0], baseline: string, local: string) =>
      operation.merge(async (input) => {
        const changes = { [paper]: 'base+theirs', [protectedPath]: 'worker bytes' };
        if (!competitor && input === path && when === 'before') competitor = await advance(changes);
        const value = await read(input);
        if (!competitor && input === path && when === 'after') competitor = await advance(changes);
        return value;
      }, baseline, local),
  };
  const send: GitHubRequest = async (url, init) => {
    const request = new URL(url);
    const route = request.pathname.slice(new URL(api).pathname.length);
    const readPath = route.replace('/contents/', '');
    if (route === '/git/ref/heads/main') captured = await reader.head();
    if (route.startsWith('/contents/')) reads.push({ head: captured, path: readPath, ref: request.searchParams.get('ref') });
    if (typeof init?.body === 'string') writes.push({ route, body: JSON.parse(init.body) });
    return git(url, init);
  };

  await writePinned(save, send);

  if (!competitor) throw new Error('The competing write did not run');
  expect(reads).toEqual([initial, competitor].flatMap(head =>
    [paper, index].map(path => ({ head, path, ref: head }))));
  expect(writes.map(({ route }) => route)).toEqual([
    '/git/trees', '/git/commits', refRoute, '/git/trees', '/git/commits', refRoute,
  ]);
  for (const [attempt, head] of [initial, competitor].entries()) {
    expect(writes[3 * attempt]?.body).toMatchObject({
      base_tree: await treeAt(head), tree: [{ path: paper }, { path: index }],
    });
    expect(writes[3 * attempt + 1]?.body).toMatchObject({ parents: [head] });
    expect(writes[3 * attempt + 2]?.body).toMatchObject({ force: false });
  }
  const tip = await reader.head();
  expect((await reader.readAt(tip, paper))?.text).toBe('base+theirs+mine');
  expect((await reader.readAt(tip, protectedPath))?.text).toBe('worker bytes');
  expect(operation.acknowledge).toHaveBeenCalledTimes(1);
});

test('remerges at a new head after a 409 ref conflict', async () => {
  const { git, reader, advance } = history();
  const { operation } = edit();
  let patches = 0;
  await writePinned(operation, async (url, init) => {
    if (init?.method === 'PATCH' && ++patches === 1) {
      await advance({ [index]: 'index+theirs' });
      return Response.json({ message: 'Conflict' }, { status: 409 });
    }
    return git(url, init);
  });
  expect(patches).toBe(2);
  expect((await reader.readAt(await reader.head(), index))?.text).toBe('index+theirs+mine');
});

test('validates a create-only write again at the retry parent', async () => {
  const { git, reader, advance } = history();
  const { operation } = edit();
  const path = 'annotations/_vault.json';
  let competing: string | undefined;
  await expect(writePinned({
    ...operation, createOnly: { path, content: 'candidate' },
    async validateCreate(read) {
      if ((await read(index))?.text !== 'index') throw new Error('Index changed');
    },
  }, async (url, init) => {
    if (init?.method === 'PATCH') competing = await advance({ [index]: 'incompatible index' });
    return git(url, init);
  })).rejects.toThrow('Index changed');
  expect(await reader.head()).toBe(competing);
  expect(await reader.readAt(await reader.head(), path)).toBeNull();
});

test.each([422, 403])('does not retry a refused ref update (%s)', async (status) => {
  const { git, reader } = history();
  const { operation } = edit();
  const initial = await reader.head();
  const send = vi.fn<GitHubRequest>(async (url, init) =>
    init?.method === 'PATCH' ? Response.json({ message: 'Invalid update' }, { status }) : git(url, init));
  await expect(writePinned(operation, send)).rejects.toThrow();
  expect(send.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
  expect(await reader.head()).toBe(initial);
  expect(operation.acknowledge).not.toHaveBeenCalled();
});

test.each([
  ['{"id":"new","value":"mine"}', true],
  ['{"id":"other","value":"mine"}', false],
  ['{"id":"new","value":"theirs"}', false],
])('keeps a competing create with bytes %s', async (content, identical) => {
  const { git, reader, advance } = history();
  const { operation } = edit();
  const path = 'annotations/new.json';
  const create = { ...operation, createOnly: { path, content: '{"id":"new","value":"mine"}' } };
  let patches = 0;
  let competitor: string | undefined;
  const save = writePinned(create, async (url, init) => {
    if (init?.method === 'PATCH' && ++patches === 1) competitor = await advance({ [path]: content });
    return git(url, init);
  });
  if (identical) await save;
  else await expect(save).rejects.toThrow();
  expect(patches).toBe(1);
  expect(await reader.head()).toBe(competitor);
  expect((await reader.readAt(await reader.head(), path))?.text).toBe(content);
  expect(operation.acknowledge).toHaveBeenCalledTimes(identical ? 1 : 0);
});

test('finds a published commit after the PATCH response is lost and the branch advances again', async () => {
  const { git, reader, advance } = history();
  const { operation } = edit();
  let patches = 0;
  await writePinned(operation, async (url, init) => {
    const response = await git(url, init);
    if (init?.method === 'PATCH' && ++patches === 1) {
      expect(response.ok).toBe(true);
      await advance({ [paper]: 'another revision', [protectedPath]: 'worker bytes' });
      throw new TypeError('Lost response');
    }
    return response;
  });
  expect(patches).toBe(1);
  expect((await reader.readAt(await reader.head(), paper))?.text).toBe('another revision');
  expect(operation.acknowledge).toHaveBeenCalledTimes(1);
});

test.each([
  ['index+theirs', 2, 'index+theirs+mine'],
  ['index+mine', 1, 'index+mine'],
])('checks the whole write when PATCH is lost before moving the ref (%s)', async (otherIndex, attempts, finalIndex) => {
  const { git, reader, advance } = history();
  const { operation } = edit();
  let patches = 0;
  await writePinned(operation, async (url, init) => {
    if (init?.method === 'PATCH' && ++patches === 1) {
      await advance({ [paper]: 'base+mine', [index]: otherIndex });
      throw new TypeError('Lost request');
    }
    if (init?.method === 'PATCH') expect(operation.acknowledge).not.toHaveBeenCalled();
    return git(url, init);
  });
  expect(patches).toBe(attempts);
  expect((await reader.readAt(await reader.head(), index))?.text).toBe(finalIndex);
  expect(operation.acknowledge).toHaveBeenCalledTimes(1);
});

test('leaves the edit pending when the ref update and readback are both unavailable', async () => {
  const { git } = history();
  const { operation } = edit();
  let patches = 0;
  await expect(writePinned(operation, (url, init) => {
    if (init?.method === 'PATCH') patches++;
    return patches ? Promise.reject(new TypeError('Offline')) : git(url, init);
  })).rejects.toThrow();
  expect(patches).toBe(1);
  expect(operation.acknowledge).not.toHaveBeenCalled();
});

test('checks vault ownership before publishing a prepared commit', async () => {
  const { git, reader } = history();
  const { operation } = edit();
  const initial = await reader.head();
  const send = vi.fn<GitHubRequest>(async (url, init) => {
    const response = await git(url, init);
    if (url.endsWith('/git/commits') && init?.method === 'POST') {
      operation.checkOwnership.mockImplementation(() => { throw new Error('Vault locked'); });
    }
    return response;
  });
  await expect(writePinned(operation, send)).rejects.toThrow('Vault locked');
  expect(send.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  expect(await reader.head()).toBe(initial);
  expect(operation.acknowledge).not.toHaveBeenCalled();
});

test('checks the session before clearing the edit after publication', async () => {
  const { git, reader } = history();
  const { operation, session } = edit();
  const initial = await reader.head();
  await expect(writePinned(operation, async (url, init) => {
    const response = await git(url, init);
    if (init?.method === 'PATCH') session.abort(new Error('Session ended'));
    return response;
  })).rejects.toThrow('Session ended');
  expect(await reader.head()).not.toBe(initial);
  expect(operation.acknowledge).not.toHaveBeenCalled();
});

test('refuses a target outside fixture mode before sending a request', async () => {
  const { operation } = edit();
  const send = vi.fn<GitHubRequest>();
  await expect(writePinned({ ...operation, target: { repo: 'example-owner/other', branch: 'main' } }, send))
    .rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
