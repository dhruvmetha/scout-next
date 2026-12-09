import { readFileSync, readdirSync } from 'node:fs';
import { expect, test } from 'vitest';

const formats = new URL('../../docs/formats/', import.meta.url);
const scan = Object.values(import.meta.glob<{
  indexedDB: Record<string, number[]>;
  localStorage: Record<string, number[]>;
  dataRepo: Record<string, number[]>;
}>('../../docs/formats/classic-scan.json', { eager: true, import: 'default' }))[0];

const databases = [
  'scholar_library_cache', 'scholar_library_cache_fence', 'scholar_kept', 'scholar_notes',
  'scholar_chats', 'scholar_pdfs', 'scholar_upload_state', 'scholar_mycopy',
];

function pages() {
  return readdirSync(formats)
    .filter(name => name.endsWith('.md') && name !== 'README.md')
    .map(name => [name, readFileSync(new URL(name, formats), 'utf8')] as const);
}

test('Each classic IndexedDB has a page', () => {
  expect(readdirSync(formats)).toEqual(expect.arrayContaining(databases.map(name => name + '.md')));
  expect(Object.keys(scan?.indexedDB ?? {}).sort()).toEqual(databases.slice().sort());
});

test('The localStorage page lists exactly the scanned keys', () => {
  const page = readFileSync(new URL('local-storage.md', formats), 'utf8');
  const keys = [...page.matchAll(/^\| `([\w-]+)` \|/gm)].map(match => match[1]).sort();
  expect(keys).toEqual(Object.keys(scan?.localStorage ?? {}).sort());
});

test('Each scanned data path belongs to a page', () => {
  if (!scan) throw new Error('Missing classic-scan.json');
  const paths = pages().flatMap(([, page]) => [...page.matchAll(/^- `([^`]+)`$/gm)].map(match => match[1]));
  expect(paths.sort()).toEqual(Object.keys(scan.dataRepo).sort());
});

test('Each format page has the seven headings in order', () => {
  for (const [name, page] of pages()) {
    expect([...page.matchAll(/^## (.+)$/gm)].map(match => match[1]), name).toEqual([
      'What it is', 'Who writes it', 'Schema version', 'Fields', 'Merge rule', 'Classic source', 'Sample',
    ]);
  }
});

test('Every JSON or CSV sample parses', () => {
  for (const [name, page] of pages()) {
    const sample = page.split('## Sample\n')[1]?.trim() ?? '';
    expect(sample, name).not.toBe('');
    if (!sample.includes('```')) continue;

    const match = /^```(json|csv|psv)\n([\s\S]+)\n```$/m.exec(sample);
    if (!match?.[2]) throw new Error(`Invalid sample fence in ${name}`);
    const [, language, body] = match;
    if (language === 'json') {
      expect(() => { JSON.parse(body); }, name).not.toThrow();
    } else {
      const separator = language === 'psv' ? '|' : ',';
      const delimiter = language === 'psv' ? '\\|' : ',';
      const cell = `(?:"(?:[^"]|"")*"|[^"${delimiter}\\r\\n]*)`;
      const row = new RegExp(`${cell}(?:${delimiter}${cell})*\\r?\\n`, 'g');
      const field = new RegExp(`${cell}${delimiter}`, 'g');
      const rows = (body + '\n').match(row) ?? [];
      expect(rows.join(''), name).toBe(body + '\n');
      expect(rows.length, name).toBeGreaterThan(1);
      const widths = rows.map(line => [...(line.replace(/\r?\n$/, '') + separator).matchAll(field)].length);
      expect(new Set(widths).size, name).toBe(1);
    }
  }
});
