import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const owners = new Map([
  ['App shell, sign-in, navigation, return checks', '4-5'],
  ['For you, Following, Filters, search, ranking', '4-5'],
  ['Lists, directories, Add paper requests', '6-7'],
  ['Interests, People, weekly note', '6-7'],
  ['Shared paper view, pane, Ten questions', '4-5'],
  ['Daily', '6-7'],
  ['Reader and Pencil', '8-9'],
  ['Vault and notes', '8-9'],
  ['Uploads, To review, Similar papers', '10-11'],
  ['Chat', '12-13'],
  ['Offline, Settings, your copies', '10-11'],
]);

function readCsv(name: string) {
  return readFileSync(new URL(`../../docs/parity/${name}.csv`, import.meta.url), 'utf8')
    .trimEnd().split(/\r?\n/).slice(1).map(row =>
      row.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
        .map(field => field.replace(/^"|"$/g, '').replaceAll('""', '"')));
}

test('the ledger covers all eleven areas', () => {
  const areas = readCsv('ledger').map(([, area]) => area);
  expect(new Set(areas)).toEqual(new Set(owners.keys()));
});

test('each ledger row has a classic function and the window that owns it', () => {
  const splitOwners = [
    [/^vault-(codec|notes-race)(-|$)/, '2-3'],
    [/^brief-/, '10-11'],
    [/^offline-(manual-keep|auto-keep|note-warm)$/, '8-9'],
    [/^(offline-|shell-return-version$)/, '12-13'],
  ] as const;

  for (const [id, area, , source, , owner] of readCsv('ledger')) {
    expect(source, id).toMatch(/^\w+:[1-9]\d*$/);
    const window = splitOwners.find(([ids]) => ids.test(id ?? ''))?.[1]
      ?? owners.get(area ?? '');
    expect(window, id).toBeDefined();
    expect(owner, id).toBe(window);
  }
});

test('each frozen page test has one area in the test inventory', () => {
  const baseline: unknown = JSON.parse(readFileSync(
    new URL('../../docs/parity/classic-baseline.json', import.meta.url), 'utf8',
  ));
  if (!baseline || typeof baseline !== 'object' || !('page_tests' in baseline)
    || !Array.isArray(baseline.page_tests)) {
    throw new Error('The baseline must list its page tests');
  }

  const paths = baseline.page_tests.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || !('path' in entry) || typeof entry.path !== 'string') {
      throw new Error('Each frozen page test must have a path');
    }
    return entry.path;
  });
  const inventory = readCsv('classic-tests').map(([path, area]) => {
    expect(owners.has(area ?? ''), path).toBe(true);
    return path;
  });
  expect(new Set(paths).size).toBe(paths.length);
  expect(inventory.sort()).toEqual(paths.sort());
});

test('every route belongs to a parity area', () => {
  const routes = readCsv('routes');
  expect(routes.length).toBeGreaterThan(0);
  for (const [route, , area] of routes) {
    expect(owners.has(area ?? ''), route).toBe(true);
  }
});

test('the notes race points to the classic save and regression test', () => {
  const row = readCsv('ledger').find(([id]) => id === 'vault-notes-race');
  expect(row?.[3]).toMatch(/^pushNotes:\d+$/);
  expect(row?.[4]).toBe('tests/notesrace/run.cjs');
});

test('each window 2-3 ledger row names an existing test', () => {
  const rows = readCsv('ledger').filter(([, , , , , owner]) => owner === '2-3');
  expect(rows).toHaveLength(4);
  for (const [id, , , , , , reference] of rows) {
    const [path = '', title = ''] = reference?.split('#') ?? [];
    expect(path, id).toMatch(/^tests\/[\w/-]+\.(test|spec)\.ts$/);
    expect(title, id).toBeTruthy();
    const source = readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
    const titles = Array.from(source.matchAll(/\b(?:test|productionTest)\(\s*(['"\x60])(.*?)\1\s*,/g), match => match[2]);
    expect(titles, id).toContain(title);
  }
});
