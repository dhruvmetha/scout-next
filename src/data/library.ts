import { lockStorage, signOutStorage } from '../platform/database';
import { isPreview } from '../platform/identity';
import { fixtureGit } from './fixture-git';
import { GitHubReadError, githubReader, type GitHubRequest } from './github';
import { isRecord } from './json';
import { flushNotes, type NotesVault } from './notes-sync';

const repository = 'dhruvmetha/scholar-dashboard-data';
const branch = 'main';
export const fixtureTarget = Object.freeze({ repo: 'example-owner/fixture-library', branch });
let active: AbortController | undefined;
let teardown = Promise.resolve();

function openSession(inspectionKey?: string) {
  const previous = active;
  const controller = new AbortController();
  const { signal } = controller;
  const ready = teardown;
  active = controller;
  previous?.abort(new Error('Library session ended'));

  async function run<T>(work: () => Promise<T>): Promise<T> {
    await ready;
    signal.throwIfAborted();
    return work();
  }

  async function end(erase: typeof lockStorage, key?: string) {
    if (active !== controller) return;
    active = undefined;
    const ending = teardown.then(() => erase(controller));
    teardown = ending.catch(() => undefined);
    try {
      if (key) localStorage.removeItem(key);
    } finally {
      controller.abort(new Error('Library session ended'));
      await ending;
    }
  }

  return {
    controller, run,
    handle: { signal, lock: () => end(lockStorage), signOut: () => end(signOutStorage, inspectionKey) } as const,
  };
}

export function openFixtureLibrary(transport?: GitHubRequest) {
  const { handle, run } = openSession();
  const { signal } = handle;
  const location = globalThis.location;
  const fixtureOrigin = typeof location !== 'undefined' && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
    ? location.origin : undefined;
  let seed: Promise<GitHubRequest> | undefined;
  const send: GitHubRequest = transport ?? (async (url, init) => {
    seed ??= fetch(`${import.meta.env.BASE_URL}fixtures/library.json`, {
      signal, ...(fixtureOrigin && { credentials: 'omit', redirect: 'error' }),
    }).then(async response => {
      if (!response.ok) throw new Error('Could not load the fixture library');
      if (fixtureOrigin && response.headers.get('x-scout-fixture-git') === '1') {
        const repo = '/repos/' + fixtureTarget.repo;
        return async (url: string, init?: RequestInit) => {
          const requested = new URL(url);
          if (requested.origin !== 'https://api.github.com' ||
            (requested.pathname !== repo && !requested.pathname.startsWith(repo + '/'))) {
            throw new Error('Unexpected fixture repository');
          }
          const headers = new Headers(init?.headers);
          headers.delete('Authorization');
          const reply = await fetch(`${fixtureOrigin}/__test__/git${requested.pathname}${requested.search}`, {
            ...init, headers, cache: 'no-store', credentials: 'omit', redirect: 'error',
          });
          // The reader checks that responses come from its virtual GitHub endpoint.
          return new Response(reply.body, { status: reply.status, headers: reply.headers });
        };
      }
      const files: unknown = await response.json();
      const entries = isRecord(files) ? Object.entries(files) : null;
      if (!entries?.every((entry): entry is [string, string] => typeof entry[1] === 'string')) {
        throw new Error('Invalid fixture library');
      }
      return fixtureGit(Object.fromEntries(entries));
    }).catch((error: unknown) => {
      seed = undefined;
      throw error;
    });
    const request = await seed;
    signal.throwIfAborted();
    return request(url, init);
  });
  return {
    ...githubReader((url, init) => run(() => send(url, init)), fixtureTarget.repo, fixtureTarget.branch, signal),
    ...handle,
    flushNotes: (vault: NotesVault) => run(() => flushNotes({ ...vault, target: fixtureTarget, signal, request: send })),
  } as const;
}

type Inspection = Pick<ReturnType<typeof githubReader>, 'head' | 'readAt'> & ReturnType<typeof openSession>['handle'];

export function openInspection(
  token: string | undefined,
  storageName: (classicName: string) => string,
  send: GitHubRequest = fetch,
): Inspection {
  const key = storageName('inspection-token');
  if (!isPreview || key !== 'sx-preview-inspection-token') throw new Error('Library inspection requires the preview identity');
  const credential = (token ?? localStorage.getItem(key))?.trim();
  if (!credential) throw new Error('An inspection token is required');

  const { controller, handle, run } = openSession(key);
  const reader = githubReader((url, init) => run(() => send(url, init)), repository, branch, handle.signal, credential);
  let candidate = token !== undefined;
  let verifiedHead: string | undefined;

  function refuse(error: unknown): never {
    if (error instanceof GitHubReadError && error.outcome === 'refused') controller.abort(error);
    handle.signal.throwIfAborted();
    throw error;
  }

  return {
    ...reader,
    ...handle,
    async head() {
      const head = await reader.head().catch(refuse);
      handle.signal.throwIfAborted();
      verifiedHead = head;
      return head;
    },
    async readAt(head, path, options) {
      const validatesCandidate = path === 'papers_database.csv' && head === verifiedHead;
      const file = await reader.readAt(head, path, options).catch(refuse);
      handle.signal.throwIfAborted();
      if (candidate && validatesCandidate && file) {
        localStorage.setItem(key, credential);
        candidate = false;
      }
      return file;
    },
  };
}
