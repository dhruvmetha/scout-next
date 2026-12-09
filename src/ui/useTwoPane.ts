import { useSyncExternalStore } from 'react';
import { breakpoint } from '../tokens/breakpoint.json';

const { value, unit } = breakpoint.split.$value;
const sidewaysPhone = breakpoint['sideways-phone'].$value;
const query = `(min-width: ${String(value)}${unit}) and (not (${sidewaysPhone}))`;
let media: MediaQueryList | undefined;
const listeners = new Set<() => void>();

function getMedia() {
  return media ??= window.matchMedia(query);
}

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  if (!listeners.size) getMedia().addEventListener('change', notify);
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      media?.removeEventListener('change', notify);
      media = undefined;
    }
  };
}

export function useTwoPane(): boolean {
  return useSyncExternalStore(subscribe, () => getMedia().matches, () => false);
}
