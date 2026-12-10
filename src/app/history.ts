import { useLayoutEffect, useSyncExternalStore } from 'react';
import type { FiltersDraft } from '../ui/FiltersPanel';
import type { SortMenu } from '../ui/SortMenu';
import { hrefFor, parseRoute, type ListingRoute, type Route } from './routes';

type ListingSource = {
  route: ListingRoute;
  sort: Parameters<typeof SortMenu>[0]['value'];
  filters: FiltersDraft;
};

type Visit = {
  route: Route;
  source: ListingSource | undefined;
  scroll: { [view in 'listing' | 'overview' | 'paper']: number };
  trigger?: HTMLElement;
};

type HistoryOptions = {
  base: string;
  sharePages: boolean;
  scrollElement: () => HTMLElement | null;
  canFollow: () => boolean;
};

const scrollView = (route: Route) => route.kind === 'paper' ? route.view : 'listing';

export function createScoutHistory({ base, sharePages, scrollElement, canFollow }: HistoryOptions) {
  const { history, location } = window;

  function allowed(route: Route): Route {
    if (route.kind === 'following' && !canFollow()) return { kind: 'all' };
    if (route.kind === 'people' && !canFollow()) return { kind: 'interests' };
    return route;
  }

  const readRoute = () => allowed(parseRoute(location.hash, location.pathname, base));

  function address(route: Route, keepEmptyHash: boolean) {
    const href = hrefFor(route, base, sharePages);
    if (keepEmptyHash && route.kind === 'all') return href.slice(0, href.indexOf('#')) + location.search;
    return href.replace('#', () => `${location.search}#`);
  }

  function freshVisit(route: Route, source?: ListingSource): Visit {
    return { route, source, scroll: { listing: 0, overview: 0, paper: 0 } };
  }

  function renderVisit(visit: Visit, focus?: HTMLElement) {
    const { route, source, scroll, trigger } = visit;
    return {
      route,
      entry: {
        source,
        selectedPaper: route.kind === 'paper' ? route.id : undefined,
        view: route.kind === 'paper' ? route.view : undefined,
        scroll: { ...scroll },
      },
      overlayOpen: !!trigger,
      scrollTop: scroll[scrollView(route)],
      focus,
    };
  }

  let visit = freshVisit(readRoute());
  let key: string = crypto.randomUUID();
  history.replaceState({ scoutNav: key }, '', address(visit.route, !location.hash));
  const visits = new Map([[key, visit]]);
  const listeners = new Set<() => void>();
  let snapshot = renderVisit(visit);

  function saveScroll() {
    const element = scrollElement();
    if (element) visit.scroll[scrollView(visit.route)] = element.scrollTop;
  }

  function publish(next: Visit, focus?: HTMLElement) {
    visit = next;
    visits.set(key, visit);
    snapshot = renderVisit(visit, focus);
    for (const listener of listeners) listener();
  }

  function writeVisit(next: Visit, replace: boolean, keepEmptyHash = false) {
    const nextKey = replace ? key : crypto.randomUUID();
    const href = address(next.route, keepEmptyHash);
    if (replace) history.replaceState({ scoutNav: nextKey }, '', href);
    else history.pushState({ scoutNav: nextKey }, '', href);
    key = nextKey;
    publish(next);
  }

  function onPop(event: PopStateEvent) {
    saveScroll();
    const state: unknown = event.state;
    const savedKey = state && typeof state === 'object' && 'scoutNav' in state && typeof state.scoutNav === 'string'
      ? state.scoutNav : undefined;
    const saved = savedKey === undefined ? undefined : visits.get(savedKey);
    const next = saved && allowed(saved.route) === saved.route ? saved : freshVisit(readRoute());
    key = savedKey ?? crypto.randomUUID();
    const href = address(next.route, !location.hash);
    if (!savedKey || href !== location.pathname + location.search + location.hash) {
      history.replaceState({ scoutNav: key }, '', href);
    }
    publish(next, visit.trigger);
  }

  return {
    scrollElement,
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      window.addEventListener('popstate', onPop);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) window.removeEventListener('popstate', onPop);
      };
    },
    navigate(target: Route, options: { source?: ListingSource; replace?: boolean } = {}) {
      const route = allowed(target);
      const current = visit.route;
      if (!visit.trigger && current.kind === route.kind &&
        (route.kind === 'all' || route.kind === 'following' || route.kind === 'daily')) {
        scrollElement()?.scrollTo(0, 0);
        return;
      }
      saveScroll();
      const source = route.kind === 'paper' ? options.source ?? visit.source : undefined;
      const next = freshVisit(route, source);
      if (options.replace && route.kind === 'paper' && current.kind === 'paper' && route.id === current.id) {
        next.scroll = visit.scroll;
      }
      const replace = options.replace === true || !!visit.trigger || (current.kind === 'search' && route.kind === 'search');
      writeVisit(next, replace);
    },
    openOverlay(trigger: HTMLElement) {
      if (visit.trigger) return;
      saveScroll();
      writeVisit({ ...visit, scroll: { ...visit.scroll }, trigger }, false, !location.hash);
    },
  };
}

export function useScoutHistory(history: ReturnType<typeof createScoutHistory>) {
  const snapshot = useSyncExternalStore(history.subscribe, history.getSnapshot);
  useLayoutEffect(() => {
    history.scrollElement()?.scrollTo(0, snapshot.scrollTop);
    snapshot.focus?.focus({ preventScroll: true });
  }, [history, snapshot]);
  return snapshot;
}
