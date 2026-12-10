import { acknowledgeCreate } from './formats/request-files';
import { GitHubCreateConflict, githubReader, isFixtureTarget, type GitHubRequest } from './github';
import { isRecord } from './json';

type FileChange = { readonly path: string; readonly content: string };
type Create = FileChange & { readonly readOptions?: Parameters<ReturnType<typeof githubReader>['readAt']>[2] };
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
  readonly createOnly: Create;
  validateCreate?(read: PinnedRead): Promise<void>;
});

function sha(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) throw new Error('Invalid Git SHA');
  return value;
}

async function matchesCreate(reader: ReturnType<typeof githubReader>, head: string, file: Create) {
  const original = new TextEncoder().encode(file.content);
  const existing = await reader.readAt(head, file.path, file.readOptions);
  if (!existing) return false;
  if (!acknowledgeCreate(original, existing.bytes)) throw new GitHubCreateConflict();
  return true;
}

export async function writePinned<Baseline, Local>(
  operation: PinnedOperation<Baseline, Local>,
  fixtureGit: GitHubRequest,
): Promise<void> {
  const { target: { repo, branch }, signal, message, maxAttempts } = operation;
  if (!isFixtureTarget(repo, branch)) {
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
    if ('createOnly' in operation) {
      if (await matchesCreate(reader, head, operation.createOnly)) return acknowledge(files);
      await operation.validateCreate?.(pinned);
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
      ? await matchesCreate(reader, current, operation.createOnly)
      : await operation.confirms(read(current), files)) return acknowledge(files);
  }
  throw new Error('Git write could not be confirmed within its retry limit');
}
