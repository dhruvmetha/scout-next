import { githubReader, type GitHubRequest } from './github';
import { flushNotes, type NotesVault } from './notes-sync';

const repository = 'dhruvmetha/scholar-dashboard-data';
const branch = 'main';
let active: AbortController | undefined;

function openSession() {
  active?.abort(new Error('Library session ended'));
  active = new AbortController();
  return active;
}

export function openFixtureLibrary(fixtureGit: GitHubRequest) {
  const target = { repo: 'example-owner/fixture-library', branch };
  const { signal } = openSession();
  return {
    ...githubReader(fixtureGit, target.repo, branch, signal),
    flushNotes: (vault: NotesVault) => flushNotes({ ...vault, target, signal, request: fixtureGit }),
  };
}

type Inspection = Pick<ReturnType<typeof githubReader>, 'head' | 'readAt'> & { signOut: () => void };

export function openInspection(
  token: string | undefined,
  storageName: (classicName: string) => string,
  send: GitHubRequest = fetch,
): Inspection {
  const key = storageName('inspection-token');
  if (key !== 'sx-preview-inspection-token') throw new Error('Library inspection requires the preview identity');
  const credential = token ?? localStorage.getItem(key);
  if (!credential?.trim()) throw new Error('An inspection token is required');
  if (token !== undefined) localStorage.setItem(key, credential);

  const session = openSession();
  return Object.assign(githubReader(send, repository, branch, session.signal, credential), {
    signOut() {
      if (active !== session) return;
      session.abort(new Error('Library session ended'));
      active = undefined;
      localStorage.removeItem(key);
    },
  });
}
