import type { GitHubRequest } from '../src/data/github';
import { isRecord } from '../src/data/json';

async function gitObject(response: Response) {
  const value: unknown = await response.json();
  if (!response.ok || !isRecord(value)) throw new Error('Invalid fixture Git response');
  return value;
}

function sha(value: unknown) {
  if (!isRecord(value) || typeof value.sha !== 'string') throw new Error('Missing fixture Git SHA');
  return value.sha;
}

export async function fixtureTreeAt(request: GitHubRequest, api: string, head: string) {
  return sha((await gitObject(await request(api + '/git/commits/' + head))).tree);
}

export async function advanceFixture(
  request: GitHubRequest, files: Record<string, string | null>, repo = 'example-owner/fixture-library',
) {
  const api = 'https://api.github.com/repos/' + repo;
  const parent = sha((await gitObject(await request(api + '/git/ref/heads/main'))).object);
  const tree = Object.entries(files).map(([path, content]) => ({
    path, type: 'blob', mode: '100644', ...(content === null ? { sha: null } : { content }),
  }));
  const post = async (path: string, body: object) =>
    sha(await gitObject(await request(api + path, { method: 'POST', body: JSON.stringify(body) })));
  const baseTree = await fixtureTreeAt(request, api, parent);
  const nextTree = await post('/git/trees', { base_tree: baseTree, tree });
  const head = await post('/git/commits', { tree: nextTree, parents: [parent], message: 'Competing fixture edit' });
  const response = await request(api + '/git/refs/heads/main', { method: 'PATCH', body: JSON.stringify({ sha: head, force: false }) });
  if (!response.ok) throw new Error('Fixture ref update rejected');
  return head;
}

export function fixtureTransaction(
  signal: AbortSignal, work: (tx: object) => { result: unknown } | undefined,
  store: (name: string) => Map<string, unknown>,
  methods: (rows: Map<string, unknown>, read: (result: unknown) => { result: unknown; onsuccess(): void },
    enqueue: (event: () => void) => void) => object,
) {
  signal.throwIfAborted();
  const events: (() => void)[] = [];
  const enqueue = (event: () => void) => { events.push(event); };
  const read = (result: unknown) => {
    const request = { result: structuredClone(result), onsuccess() {} };
    enqueue(() => { request.onsuccess(); });
    return request;
  };
  const result = work({ objectStore(name: string) {
    const rows = store(name);
    return {
      get: (key: string) => read(rows.get(key)),
      put: (value: unknown, key: string) => { rows.set(key, structuredClone(value)); },
      ...methods(rows, read, enqueue),
    };
  } });
  for (const event of events) event();
  return Promise.resolve(result?.result);
}
