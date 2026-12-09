import { readFileSync, writeFileSync } from 'node:fs';

const source = readFileSync(process.env.CLASSIC_INDEX, 'utf8');
const scan = { indexedDB: {}, localStorage: {}, sessionStorage: {}, dataRepo: {} };

const sessionKeys = new Set([...source.matchAll(/sessionStorage\.(?:getItem|setItem|removeItem)\('([^']+)'/g)].map(match => match[1]));
const literals = new Map([...source.matchAll(/\bconst (\w+) = '([\w-]+)'/g)].map(([, name, value]) => [name, value]));
const databases = new Set([...source.matchAll(/indexedDB\.open\(('([\w-]+)'|\w+),/g)]
  .map(([, name, value]) => value ?? literals.get(name)));

// The page builds these paths from several literals and IDs.
const families = {
  'annotations/<paper-id>.json': /(?:nf(?:Load|Get|Save)|ghNoteRead)\((?:p\.|obj\.)?id\s*\+\s*'\.json'|name = p\.id \+ '\.json'/,
  'annotations/upload-state-<upload-id>.json': /return 'upload-state-' \+ id \+ '\.json'/,
  'annotations/up-review-folders-v1.json': /reviewRecord\('up-review-folders-v1',/,
  'annotations/chats/<vault-id>/<paper-id>/catalog.json': /base\s*\+\s*'catalog\.json'/,
  'annotations/chats/<vault-id>/<paper-id>/catalog/<bucket>.json': /base\s*\+\s*'catalog\//,
  'annotations/chats/<vault-id>/<paper-id>/turns/<turn-id>.json': /base\s*\+\s*'turns\//,
  'annotations/uploads/<vault-id>/<upload-id>/manifest.json': /base \+ 'manifest\.json'/,
  'annotations/uploads/<vault-id>/<upload-id>/<part-id>.bin': /base \+ chatId\(\) \+ '\.bin'/,
  'briefs/<paper-id>.json': /return 'briefs\/' \+ pid \+ '\.json'/,
  'requests/<request-id>.json': /requestPath\((?:r|request)\.id\)/,
  'requests/<request-id>.stop.json': /requestPath\(r\.id, 'stop'\)/,
  'requests/<request-id>.status.json': /requestPath\(local\.request\.id, 'status'\)|files\.get\(r\.id \+ '\.status\.json'\)/,
};

for (const [index, line] of source.split('\n').entries()) {
  const hits = { indexedDB: new Set(), localStorage: new Set(), sessionStorage: new Set(), dataRepo: new Set() };
  for (const [, name] of line.matchAll(/indexedDB\.(?:open|deleteDatabase)\((\w+)[,)]/g)) {
    if (literals.has(name)) hits.indexedDB.add(literals.get(name));
  }
  for (const [, literal] of line.matchAll(/['"`]([\w./-]+)['"`]/g)) {
    if (databases.has(literal)) hits.indexedDB.add(literal);
    else if (sessionKeys.has(literal)) hits.sessionStorage.add(literal);
    else if (/^(?:(?:scholar_|scout_|claude_bridge_|chat_)[\w-]+|gh_pat(?:_ok)?|claude_api_key)$/.test(literal)) hits.localStorage.add(literal);

    if (/^(?:_vault|_index|up-review-folders-v1)\.json$/.test(literal)) hits.dataRepo.add('annotations/' + literal);
    else if (/^(?:annotations\/|briefs\/|daily\/|seal\/)[\w.-]+\.json$|^[a-z][\w-]*\.(?:csv|json)$/.test(literal)
      && !['catalog.json', 'manifest.json', 'brief_recipe.json'].includes(literal)) hits.dataRepo.add(literal);
  }
  for (const [path, pattern] of Object.entries(families)) {
    if (pattern.test(line)) hits.dataRepo.add(path);
  }
  for (const [kind, names] of Object.entries(hits)) {
    for (const name of names) (scan[kind][name] ??= []).push(index + 1);
  }
}

writeFileSync(new URL('../docs/formats/classic-scan.json', import.meta.url), JSON.stringify(scan, null, 2) + '\n');
for (const [kind, entries] of Object.entries(scan)) console.log(kind + ': ' + Object.keys(entries).length);
