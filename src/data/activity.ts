import { readActivity } from './formats/worker-files';
import { GitHubReadError, type githubReader } from './github';

type Session = Pick<ReturnType<typeof githubReader>, 'readAt'> & { readonly signal: AbortSignal };
type Note = ReturnType<typeof readActivity>;
export type ActivityState =
  | { state: 'loading' | 'absent' | 'invalid' | 'failed' }
  | { state: 'ready'; note: Note };

export function createActivity({ readAt, signal }: Session, head: string) {
  const loading: ActivityState = { state: 'loading' };
  let state: ActivityState = loading;
  let generation = 0;
  let pending: Promise<void> | undefined;
  const listeners = new Set<() => void>();

  function publish(next: ActivityState) {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  }

  function enter() {
    if (signal.aborted || pending) return pending;
    const at = head;
    const started = generation;
    const obsolete = () => signal.aborted || started !== generation;
    pending = Promise.resolve().then(async () => {
      if (obsolete()) return;
      let file;
      try {
        file = await readAt(at, 'activity.json');
      } catch (error) {
        if (obsolete()) return;
        publish({ state: error instanceof GitHubReadError && error.outcome === 'invalid' ? 'invalid' : 'failed' });
        return;
      }
      if (obsolete()) return;
      if (!file) {
        publish({ state: 'absent' });
        return;
      }
      let note;
      try {
        note = readActivity(file.bytes);
      } catch {
        publish({ state: 'invalid' });
        return;
      }
      publish({ state: 'ready', note });
    });
    return pending;
  }

  function refresh(acceptedHead: string, visible: boolean) {
    if (signal.aborted) return;
    generation++;
    head = acceptedHead;
    pending = undefined;
    publish(loading);
    if (visible) return enter();
  }

  signal.addEventListener('abort', () => {
    pending = undefined;
    publish(loading);
    listeners.clear();
  }, { once: true });

  return {
    getState: (): ActivityState => state,
    enter,
    refresh,
    retry: () => state.state === 'failed' ? refresh(head, true) : undefined,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export function noteAfter(note: Pick<Note, 'generated_at'> | null, day: string | undefined) {
  if (!note || !day) return false;
  const at = Date.parse(note.generated_at);
  const end = Date.parse(day.trim() + 'T23:59:59.999');
  return at > end && at <= Date.now();
}
