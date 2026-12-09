import { readFileSync, writeFileSync } from 'node:fs';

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

export function scanClassicStorage(source) {
  const scan = {
    indexedDB: Object.create(null), localStorage: Object.create(null),
    sessionStorage: Object.create(null), dataRepo: Object.create(null),
  };
  const keys = new Map();
  const binding = /\w+\s*=\s*(?:'[^'\n]*'|"[^"\n]*"|`[^`\n]*`)/.source;
  for (const [, bindings] of source.matchAll(new RegExp(`\\bconst\\s+(${binding}(?:\\s*,\\s*${binding})*)`, 'g'))) {
    for (const [, name, value] of bindings.matchAll(/(\w+)\s*=\s*['"`]([\w-]+)['"`]/g)) keys.set(name, [value]);
  }

  for (const [, name, body] of source.matchAll(/\b([A-Z][A-Z_]+)\s*=\s*\{([^{}\n]*)\}/g)) {
    const values = [];
    for (const [, property, , literal, constant] of body.matchAll(/(?:^|,)\s*(\w+):\s*(?:(['"`])([\w-]+)\2|(\w+))(?=\s*(?:,|$))/g)) {
      const propertyKeys = literal ? [literal] : keys.get(constant) ?? [];
      keys.set(`${name}.${property}`, propertyKeys);
      values.push(...propertyKeys);
    }
    keys.set(`${name}[]`, values);
  }
  for (const [, name, , first, , second] of source.matchAll(/\bfunction (\w+)\(\)\s*\{\s*return [^;\n]+\?\s*(['"`])([\w-]+)\2\s*:\s*(['"`])([\w-]+)\4\s*;/g)) {
    keys.set(`${name}()`, [first, second]);
  }

  for (const [index, line] of source.split('\n').entries()) {
    const hits = { indexedDB: new Set(), localStorage: new Set(), sessionStorage: new Set(), dataRepo: new Set() };
    for (const [, database, storage, , literal, expression] of line.matchAll(/\b(?:(indexedDB)\.(?:open|deleteDatabase)|(localStorage|sessionStorage)\.(?:getItem|setItem|removeItem)|checkedStorage(?:Set|Remove)|private(?:Set|Remove))\(\s*(?:(['"`])([\w-]+)\3|(\w+(?:\.\w+|\[\w+\]|\(\))?))\s*(?=[,)])/g)) {
      const kind = database ?? storage ?? 'localStorage';
      for (const key of literal ? [literal] : keys.get(expression?.replace(/\[\w+\]/, '[]')) ?? []) {
        hits[kind].add(key);
      }
    }
    for (const [, literal] of line.matchAll(/['"`]([\w./-]+)['"`]/g)) {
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
  return scan;
}

if (import.meta.main) {
  const scan = scanClassicStorage(readFileSync(process.env.CLASSIC_INDEX, 'utf8'));
  writeFileSync(new URL('../docs/formats/classic-scan.json', import.meta.url), JSON.stringify(scan, null, 2) + '\n');
  for (const [kind, entries] of Object.entries(scan)) console.log(kind + ': ' + Object.keys(entries).length);
}
