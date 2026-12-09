import { githubReader, type GitHubRequest } from './github';

type FileChange = { readonly path: string; readonly content: string };
type PinnedRead = (path: string) => ReturnType<ReturnType<typeof githubReader>['readAt']>;

export type PinnedOperation<Baseline, Local> = {
  readonly target: { readonly repo: string; readonly branch: string };
  readonly signal: AbortSignal;
  readonly message: string;
  readonly maxAttempts: number;
  checkOwnership(): void;
  acknowledge(files: readonly FileChange[]): void | Promise<void>;
} & ({
  readonly baseline: Baseline;
  readonly local: Local;
  merge(read: PinnedRead, baseline: Baseline, local: Local): Promise<readonly FileChange[]>;
  confirms(read: PinnedRead, files: readonly FileChange[]): Promise<boolean>;
} | {
  readonly createOnly: FileChange;
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sha(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) throw new Error('Invalid Git SHA');
  return value;
}

async function matchesCreate(read: PinnedRead, file: FileChange) {
  const existing = await read(file.path);
  if (!existing) return false;
  const original = new TextEncoder().encode(file.content);
  if (existing.bytes.length !== original.length || !existing.bytes.every((byte, i) => byte === original[i])) {
    throw new Error('A different file already exists at this path');
  }
  return true;
}

export async function writePinned<Baseline, Local>(
  operation: PinnedOperation<Baseline, Local>,
  fixtureGit: GitHubRequest,
): Promise<void> {
  const { target: { repo, branch }, signal, message, maxAttempts } = operation;
  if (branch !== 'main' || (repo !== 'example-owner/fixture-library' && repo !== 'synthetic/private-papers')) {
    throw new Error('Writing requires a fixture target');
  }

  const reader = githubReader((url, init) => fixtureGit(url, {
    ...init, cache: 'no-store', credentials: 'omit', redirect: 'error',
  }), repo, branch, signal);
  const base = `https://api.github.com/repos/${repo}/git`;
  const read = (head: string): PinnedRead => path => reader.readAt(head, path);

  function request(route: string, method: string, body?: object) {
    return reader.request(base + route, { method, ...(body && {
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }) });
  }

  async function readObject(response: Response): Promise<Record<string, unknown>> {
    if (!response.ok) throw new Error(`Git request failed (${String(response.status)})`);
    const data: unknown = await response.json();
    if (!isRecord(data)) throw new Error('Invalid Git response');
    return data;
  }

  async function commitAt(head: string) {
    const commit = await readObject(await request('/commits/' + head, 'GET'));
    if (commit.sha !== head || !isRecord(commit.tree) || !Array.isArray(commit.parents)) {
      throw new Error('Invalid Git commit');
    }
    return {
      tree: sha(commit.tree.sha),
      parents: commit.parents.map((parent: unknown) => sha(isRecord(parent) ? parent.sha : undefined)),
    };
  }

  async function acknowledge(files: readonly FileChange[]) {
    signal.throwIfAborted();
    operation.checkOwnership();
    await operation.acknowledge(files);
  }

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    operation.checkOwnership();
    const head = await reader.head();
    const pinned = read(head);
    const files = 'createOnly' in operation
      ? [operation.createOnly]
      : await operation.merge(pinned, operation.baseline, operation.local);
    if ('createOnly' in operation && await matchesCreate(pinned, operation.createOnly)) {
      return acknowledge(files);
    }

    const { tree: baseTree } = await commitAt(head);
    const tree = await readObject(await request('/trees', 'POST', {
      base_tree: baseTree,
      tree: files.map(({ path, content }) => ({ path, content, mode: '100644', type: 'blob' })),
    }));
    const candidate = sha((await readObject(await request('/commits', 'POST', {
      tree: sha(tree.sha), parents: [head], message,
    }))).sha);

    operation.checkOwnership();
    const response = await request('/refs/heads/' + branch, 'PATCH', { sha: candidate, force: false })
      .catch(() => undefined);
    signal.throwIfAborted();
    const result: unknown = await response?.json().catch(() => undefined);
    const status = response?.status;
    if (status === 200 && isRecord(result) && result.ref === `refs/heads/${branch}` &&
      isRecord(result.object) && result.object.sha === candidate && result.object.type === 'commit') {
      return acknowledge(files);
    }
    if (status === 409 || (status === 422 && isRecord(result) && result.message === 'Update is not a fast forward')) {
      continue;
    }
    if (status !== undefined && status >= 400 && status < 500) {
      throw new Error(`Git ref update failed (${String(status)})`);
    }

    const current = await reader.head();
    const remaining = [current];
    const seen = new Set([head]);
    while (remaining.length) {
      const commit = remaining.pop();
      if (commit === candidate) return acknowledge(files);
      if (commit === undefined || seen.has(commit)) continue;
      seen.add(commit);
      remaining.push(...(await commitAt(commit)).parents);
    }
    if ('createOnly' in operation
      ? await matchesCreate(read(current), operation.createOnly)
      : await operation.confirms(read(current), files)) return acknowledge(files);
  }
  throw new Error('Git write could not be confirmed within its retry limit');
}
