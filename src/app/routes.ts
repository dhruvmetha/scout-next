import type { PaperView } from '../ui/ViewSwitch';

export type ListingRoute =
  | { kind: 'all' | 'following' | 'daily' | 'top' }
  | { kind: 'search'; query: string }
  | { kind: 'list' | 'interest'; name: string }
  | { kind: 'venue'; name: string; year?: number };

export type Route = ListingRoute
  | { kind: 'lists' | 'interests' | 'people' | 'settings' }
  | { kind: 'paper'; id: string; view: PaperView; panel?: 'notes' | 'pdf' };

const shareId = /^[a-z0-9][a-z0-9-]*$/;

function decode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
}

export function parseRoute(hash: string, pathname: string, base: string): Route {
  const root = base.endsWith('/') ? base : `${base}/`;
  if (!hash && pathname.startsWith(`${root}p/`)) {
    const id = pathname.slice(root.length + 2).replace(/\/$/, '');
    if (shareId.test(id)) return { kind: 'paper', id, view: 'overview' };
  }

  const path = hash.replace(/^#/, '');
  const [kind, ...segments] = path.split('/');
  switch (path) {
    case 'following':
    case 'daily':
    case 'top':
    case 'interests':
    case 'people':
    case 'settings':
      return { kind: path };
    case 'lists':
    case 'library':
      return { kind: 'lists' };
  }

  const rawName = segments.join('/');
  switch (kind) {
    case 'list': {
      const name = decode(rawName);
      return name ? { kind, name } : { kind: 'lists' };
    }
    case 'interest': {
      const name = decode(rawName);
      if (name) return { kind, name };
      break;
    }
    case 'venue': {
      const year = segments.length > 1 ? /\/([0-9]{4})$/.exec(rawName)?.[1] : undefined;
      const name = decode(year ? rawName.slice(0, -5) : rawName);
      if (name) return year ? { kind, name, year: Number(year) } : { kind, name };
      break;
    }
    case 'interests':
      return { kind };
    case 'paper': {
      const suffix = /\/(questions|read)$/.exec(rawName)?.[0];
      const id = decode(suffix ? rawName.slice(0, -suffix.length) : rawName);
      if (id) return { kind, id, view: suffix === '/read' ? 'paper' : 'overview' };
      break;
    }
    case 'read': {
      const value = decode(rawName);
      const suffix = /\/(notes|pdf)$/.exec(value)?.[1];
      const panel = suffix === 'notes' || suffix === 'pdf' ? suffix : undefined;
      const id = panel ? value.slice(0, -panel.length - 1) : value;
      if (id) return { kind: 'paper', id, view: 'paper', ...(panel && { panel }) };
      break;
    }
  }
  if (path === 'search' || path.startsWith('search?q=')) {
    return { kind: 'search', query: decode(path.slice('search?q='.length)) };
  }
  return { kind: 'all' };
}

export function hrefFor(route: Route, base: string, sharePages: boolean): string {
  const root = base.endsWith('/') ? base : `${base}/`;
  switch (route.kind) {
    case 'search':
      return `${root}#search${route.query ? `?q=${encodeURIComponent(route.query)}` : ''}`;
    case 'list':
    case 'interest':
      return `${root}#${route.kind}/${encodeURIComponent(route.name)}`;
    case 'venue':
      return `${root}#venue/${encodeURIComponent(route.name)}${route.year === undefined ? '' : `/${String(route.year)}`}`;
    case 'paper': {
      const share = sharePages && shareId.test(route.id) && !/^up-[0-9a-f]{12}$/.test(route.id);
      const path = share ? `${root}p/${route.id}/` : root;
      return `${path}#paper/${encodeURIComponent(route.id)}${route.view === 'paper' ? '/read' : ''}`;
    }
    default:
      return `${root}#${route.kind}`;
  }
}
