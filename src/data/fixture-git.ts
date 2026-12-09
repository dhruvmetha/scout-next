const raw = 'application/vnd.github.raw+json';
const encode = new TextEncoder();

function base64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary).replace(/.{60}/g, '$&\n');
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(message: string) {
  return Response.json({ message }, { status: 422 });
}

export function fixtureGit(files: Readonly<Record<string, string | Uint8Array>>): typeof fetch {
  const blobs = new Map<string, Uint8Array<ArrayBuffer>>();
  const trees = new Map<string, Map<string, string>>();
  const commits = new Map<string, ReturnType<typeof commit>>();
  let sequence = 0;

  async function blob(bytes: Uint8Array<ArrayBuffer>) {
    const header = encode.encode(`blob ${String(bytes.length)}\0`);
    const input = new Uint8Array(header.length + bytes.length);
    input.set(header);
    input.set(bytes, header.length);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', input));
    const sha = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    blobs.set(sha, bytes);
    return sha;
  }

  function tree(paths: Map<string, string>) {
    const sha = (++sequence).toString(16).padStart(40, '0');
    trees.set(sha, paths);
    return sha;
  }

  function commit(tree: string, message: string, parent?: string) {
    return {
      sha: (++sequence).toString(16).padStart(40, '0'), tree: { sha: tree }, message,
      parents: parent ? [{ sha: parent }] : [],
    };
  }

  const initial = Promise.all(Object.entries(files).map(async ([path, content]) =>
    [path, await blob(typeof content === 'string' ? encode.encode(content) : new Uint8Array(content))] as const))
    .then((paths) => {
      const first = commit(tree(new Map(paths)), 'Initial fixture');
      commits.set(first.sha, first);
      return first;
    });
  let tip: ReturnType<typeof commit> | undefined;

  function info(path: string, sha: string) {
    return { type: 'file', name: path.slice(path.lastIndexOf('/') + 1), path, sha, size: blobs.get(sha)?.length };
  }

  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const [, repo, route = ''] = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(url.pathname) ?? [];
    const missing = () => Response.json({ message: 'Not Found' }, { status: 404 });
    if (url.origin !== 'https://api.github.com' || !repo) return missing();
    const first = await initial;
    tip ??= first;
    const ref = (sha: string) => ({ ref: 'refs/heads/main', object: { sha, type: 'commit' } });
    const path = route.startsWith('/contents/') ? decodeURIComponent(route.slice(10)) : null;
    if (request.method === 'GET') {
      if (route === '') return Response.json({ full_name: repo, private: true, default_branch: 'main', permissions: { push: true } });
      if (route === '/git/ref/heads/main') return Response.json(ref(tip.sha));
      if (route.startsWith('/git/commits/')) {
        const found = commits.get(route.slice(13));
        return found ? Response.json(found) : missing();
      }
      if (route.startsWith('/git/blobs/')) {
        const sha = route.slice(11);
        const bytes = blobs.get(sha);
        if (!bytes) return missing();
        return request.headers.get('accept')?.includes(raw)
          ? new Response(bytes, { headers: { 'content-type': raw } })
          : Response.json({ sha, size: bytes.length, encoding: 'base64', content: base64(bytes) });
      }
      if (path !== null) {
        const at = url.searchParams.get('ref') ?? 'main';
        const head = at === 'main' ? tip : commits.get(at);
        const paths = head && trees.get(head.tree.sha);
        if (!paths) return missing();
        const sha = paths.get(path);
        const bytes = sha && blobs.get(sha);
        if (sha && bytes) return Response.json({
          ...info(path, sha), ...(bytes.length <= 1024 * 1024
            ? { content: base64(bytes), encoding: 'base64' }
            : { content: '', encoding: 'none' }),
        });
        const prefix = path ? path + '/' : '';
        const entries = new Map<string, ReturnType<typeof info> | { type: 'dir'; name: string; path: string }>();
        for (const [name, blob] of paths) {
          if (!name.startsWith(prefix)) continue;
          const child = name.slice(prefix.length).split('/')[0];
          if (!child) continue;
          entries.set(child, name === prefix + child ? info(name, blob) : { type: 'dir', name: child, path: prefix + child });
        }
        return entries.size || !path ? Response.json([...entries.values()]) : missing();
      }
      return missing();
    }

    const body: unknown = await request.json().catch(() => null);
    if (!object(body)) return invalid('Expected a JSON object');
    if ((request.method === 'POST' && route === '/git/blobs') || (request.method === 'PUT' && path)) {
      if (typeof body.content !== 'string' || (request.method === 'POST' && body.encoding !== 'base64')) return invalid('Invalid blob');
      let bytes;
      try {
        bytes = Uint8Array.from(atob(body.content), (character) => character.charCodeAt(0));
      } catch {
        return invalid('Invalid base64 blob');
      }
      const sha = await blob(bytes);
      if (request.method === 'POST') return Response.json({ sha }, { status: 201 });
      const paths = trees.get(tip.tree.sha);
      if (!path || body.branch !== 'main' || 'sha' in body || typeof body.message !== 'string' || !paths || paths.has(path)) {
        return invalid('Contents file already exists or create is invalid');
      }
      const next = commit(tree(new Map(paths).set(path, sha)), body.message, tip.sha);
      commits.set(next.sha, next);
      tip = next;
      return Response.json({ content: info(path, sha), commit: next }, { status: 201 });
    }
    if (request.method === 'POST' && route === '/git/trees') {
      const base = typeof body.base_tree === 'string' && trees.get(body.base_tree);
      if (!base || !Array.isArray(body.tree)) return invalid('Invalid base tree or entries');
      const paths = new Map(base);
      for (const entry of body.tree as unknown[]) {
        if (!object(entry) || typeof entry.path !== 'string' || entry.type !== 'blob' || entry.mode !== '100644') return invalid('Invalid tree entry');
        if (typeof entry.content === 'string') paths.set(entry.path, await blob(encode.encode(entry.content)));
        else if (entry.sha === null) paths.delete(entry.path);
        else if (typeof entry.sha === 'string' && blobs.has(entry.sha)) paths.set(entry.path, entry.sha);
        else return invalid('Unknown blob');
      }
      return Response.json({ sha: tree(paths) }, { status: 201 });
    }
    if (request.method === 'POST' && route === '/git/commits') {
      const parents: unknown = body.parents;
      const parent: unknown = Array.isArray(parents) && parents.length === 1 ? parents[0] : null;
      if (typeof parent !== 'string' || !commits.has(parent) || typeof body.tree !== 'string'
        || !trees.has(body.tree) || typeof body.message !== 'string') return invalid('Invalid commit');
      const next = commit(body.tree, body.message, parent);
      commits.set(next.sha, next);
      return Response.json(next, { status: 201 });
    }
    if (request.method === 'PATCH' && route === '/git/refs/heads/main') {
      const next = typeof body.sha === 'string' && commits.get(body.sha);
      if (body.force !== false || !next || next.parents[0]?.sha !== tip.sha) return invalid('Update is not a fast forward');
      tip = next;
      return Response.json(ref(tip.sha));
    }
    return missing();
  };
}
