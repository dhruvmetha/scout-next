import { readDelimited } from './delimited';

type Row = Readonly<Record<string, string>>;
type Table = { header: readonly string[]; rows: readonly Row[] };

const peopleFile = 'people_database.csv';
const directoryLimit = 2 * 1024 * 1024;
const peopleLimit = 256 * 1024;
const peopleHeader = [
  'person_key', 'display_name', 'status', 'aliases', 'openalex_ids', 'discovered_from',
  'date_added', 'date_updated', 'notes', 'episode',
];
const encoder = new TextEncoder();
const episodePattern = /^[0-9a-f]{16}$/;

function cell(row: Row | null, column: string) {
  return row && Object.hasOwn(row, column) ? row[column] ?? '' : '';
}

function names(text: string) {
  return text.split('|').map(name => name.trim()).filter(Boolean);
}

function writeTable(header: readonly string[], rows: readonly Row[], limit: number) {
  const text = [header, ...rows.map(row => header.map(column => cell(row, column)))]
    .map(row => row.map(value => /[",\r\n\uFEFF]|^ | $/.test(value) ? `"${value.replaceAll('"', '""')}"` : value).join(','))
    .join('\r\n') + '\r\n';
  const bytes = encoder.encode(text);
  if (bytes.length > limit) throw new Error('The directory is too large.');
  return bytes;
}

function readNamedDirectory(bytes: Uint8Array, file: string, key: string, delimiter: ',' | '|'): Table {
  const { header, rows } = readDelimited(bytes, file, directoryLimit, delimiter);
  if (!header.includes(key) || !header.includes('status')) {
    throw new Error(`${file} is missing a required column.`);
  }
  return { header, rows: rows.filter(row => cell(row, key).trim()) };
}

export function readInterests(bytes: Uint8Array): Table {
  return readNamedDirectory(bytes, 'interests_database.csv', 'interest_name', ',');
}

export function readGroups(bytes: Uint8Array): Table {
  return readNamedDirectory(bytes, 'groups_database.csv', 'group_name', '|');
}

export function interestNames(rows: readonly Row[]) {
  const owners = new Map<string, Row>();
  for (const row of rows) {
    for (const name of [cell(row, 'interest_name').trim(), ...names(cell(row, 'aliases'))]) {
      const key = name.toLowerCase();
      const owner = owners.get(key);
      if (owner && owner !== row) throw new Error(`The interest name "${name}" is already in use.`);
      owners.set(key, row);
    }
  }
  return owners;
}

export type InterestInverse = { before: Row; after: Row | null; expected: Row; draft?: true };
export type InterestEdit = { before: Row | null; after: Row; draft?: true; renameFrom?: string } | InterestInverse;
type InterestMerge = {
  bytes: Uint8Array; rows: readonly Row[]; inverse: readonly InterestInverse[]; changed: boolean;
};

export function mergeInterests(bytes: Uint8Array, edits: readonly InterestEdit[]): Uint8Array;
export function mergeInterests(table: Table, edits: readonly InterestEdit[]): InterestMerge;
export function mergeInterests(input: Uint8Array | Table, edits: readonly InterestEdit[]): Uint8Array | InterestMerge {
  const { header, rows } = input instanceof Uint8Array ? readInterests(input) : input;
  const owners = interestNames(rows);
  const merged = new Map(rows.map(row => [row, { ...row }]));
  const added: Record<string, string>[] = [];
  const inverse: InterestInverse[] = [];
  for (const [index, edit] of edits.entries()) {
    const { before, after } = edit;
    const name = cell(after, 'interest_name').trim();
    const oldName = cell(before, 'interest_name').trim();
    const source = before ? owners.get(oldName.toLowerCase()) : undefined;
    const remote = source && merged.get(source);
    if ('expected' in edit) {
      const columns = after ? Object.keys(edit.expected) : [...header, ...Object.keys(edit.expected)];
      if (!remote || columns.some(column => cell(remote, column) !== cell(edit.expected, column))) {
        if (index === 0 && name !== oldName) break;
        continue;
      }
    }
    if (!after) {
      if (source) merged.delete(source);
      continue;
    }
    const renamed = before !== null && name !== oldName;
    if (!before || renamed) {
      if (!name || /[|,]/.test(name) || name.length > 120) throw new Error('The interest name is invalid.');
      const owner = owners.get(name.toLowerCase());
      if (owner && owner !== source) throw new Error(`The interest name "${name}" is already in use.`);
    }
    if (renamed && !edit.draft && !header.includes('aliases')) throw new Error('The directory cannot keep old interest names.');

    const previousRow = remote ? { ...remote } : null;
    const row = remote ?? Object.fromEntries(header.map(column => [column, '']));
    if (!remote) added.push(row);
    for (const column of header) {
      const value = cell(after, column);
      if (remote && value === cell(before, column)) continue;
      if (column === 'aliases' && remote) {
        const previous = names(cell(before, column));
        const next = names(value);
        const latest = names(cell(row, column));
        row[column] = [
          ...latest.filter(alias => !previous.includes(alias) || next.includes(alias)),
          ...next.filter(alias => !previous.includes(alias) && !latest.includes(alias)),
        ].join('|');
      } else if (column === 'related_to') {
        row[column] = value.split(',').map(part => {
          const alias = part.trim();
          const owner = owners.get(alias.toLowerCase());
          return owner ? part.replace(alias, () => cell(merged.get(owner) ?? owner, 'interest_name').trim()) : part;
        }).join(',');
      } else {
        row[column] = value;
      }
    }
    if (renamed && !edit.draft) {
      const aliases = names(cell(row, 'aliases')).filter(alias => alias.toLowerCase() !== name.toLowerCase());
      const saved = [oldName, cell(previousRow, 'interest_name').trim()].filter(alias => alias && alias !== name);
      row.aliases = [...new Set([...aliases, ...saved])].join('|');
    }
    const written = { ...row };
    const changed = header.filter(column => cell(previousRow, column) !== cell(written, column));
    if (!previousRow) {
      inverse.push({ before: written, after: null, expected: written });
    } else if (changed.length) {
      const checked = changed.filter(column => column !== 'aliases');
      if (header.includes('date_updated')) checked.push('date_updated');
      inverse.push({
        before: written, after: previousRow, ...(edit.draft && { draft: edit.draft }),
        expected: Object.fromEntries(checked.map(column => [column, cell(written, column)])),
      });
    }
    const retired = 'expected' in edit ? undefined : edit.renameFrom ?? (renamed ? oldName : undefined);
    if (retired && header.includes('related_to')) {
      for (const peer of [...merged.values(), ...added]) {
        const before = cell(peer, 'related_to');
        if (peer === row || !before) continue;
        const related = before.split(',').map(part => part.trim().toLowerCase() === retired.toLowerCase()
          ? part.replace(part.trim(), () => name) : part).join(',');
        if (related === before) continue;
        const previousPeer = { ...peer };
        peer.related_to = related;
        inverse.push({ before: { ...peer }, after: previousPeer, expected: { related_to: related } });
      }
    }
  }
  const final = [...merged.values(), ...added];
  interestNames(final);
  const bytes = writeTable(header, final, directoryLimit);
  return input instanceof Uint8Array ? bytes : {
    bytes, rows: final, inverse, changed: inverse.length > 0 || final.length !== rows.length,
  };
}

function oversizedPeopleField(value: string) {
  return value.length > 131072 && Array.from(value).length > 131072;
}

function validatePeopleRows(rows: readonly Row[]) {
  const keys = new Set<string>();
  for (const row of rows) {
    const key = cell(row, 'person_key').trim();
    const name = cell(row, 'display_name').trim();
    const characters = Array.from(name);
    const episode = cell(row, 'episode').trim();
    if (key.length > 80 || !/^[a-z0-9]+(?:-[a-z0-9]+){1,7}$/.test(key) || keys.has(key)
      || !name || characters.length > 120
      || characters.some(char => char < ' ' || char === '\u007f' || (char >= '\ud800' && char <= '\udfff'))
      || names(cell(row, 'openalex_ids')).some(id => !/^A\d{4,15}$/.test(id))
      || (episode && !episodePattern.test(episode))
      || Object.values(row).some(oversizedPeopleField)) {
      throw new Error('The People directory has an invalid row.');
    }
    keys.add(key);
  }
}

export function readPeople(bytes: Uint8Array | null): Table {
  if (bytes === null) return { header: [...peopleHeader], rows: [] };
  if (bytes.length > peopleLimit) throw new Error('The People directory is too large.');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/^[\r\n]/.test(text)) throw new Error('The People directory is missing its header.');
  // The worker accepts bare CR records and literal quotes inside unquoted fields.
  const normalized = text.replace(/"(?:[^"]|"")*"(?=[,\r\n]|$)|[^,\r\n]+|\r(?!\n)/g, field => {
    if (field === '\r') return '\n';
    return !field.startsWith('"') && field.includes('"') ? `"${field.replaceAll('"', '""')}"` : field;
  });
  const input = normalized === text ? bytes : encoder.encode(normalized);
  const table = readDelimited(input, peopleFile, Math.max(peopleLimit, input.length));
  if (['person_key', 'display_name', 'status'].some(name => !table.header.includes(name))) {
    throw new Error(`${peopleFile} is missing a required column.`);
  }
  if (table.header.some(oversizedPeopleField)) throw new Error('The People directory has an invalid header.');
  validatePeopleRows(table.rows);
  return table;
}

export function peopleFold(name: string) {
  const parts = name.normalize('NFKD').replace(/['`‘’ʼ]|\P{ASCII}/gu, '')
    .toLowerCase().split(/[^a-z0-9]+/).filter(part => part && !['jr', 'sr', 'ii', 'iii', 'iv'].includes(part));
  return parts.length >= 3 ? `${parts[0] ?? ''} ${parts.at(-1) ?? ''}` : parts.join(' ');
}

export function peopleKey(name: string) {
  const fold = peopleFold(name);
  return fold.includes(' ') && fold.length <= 80 ? fold.replaceAll(' ', '-') : null;
}

type PersonAction = {
  row: Row;
  change: { status: 'confirmed'; date_updated: string; episode: string } | { status: 'rejected'; date_updated: string };
};
type PersonUndo = { key: string; before: Row | null; written: Row };

export function mergePeople(
  bytes: Uint8Array | null, edit: PersonAction | PersonUndo,
): { bytes: Uint8Array | null; undo?: PersonUndo } {
  const table = readPeople(bytes);
  const header = [...new Set([...table.header, ...peopleHeader])];
  let rows = table.rows;
  const key = 'key' in edit ? edit.key : cell(edit.row, 'person_key').trim();
  const byKey = rows.find(row => cell(row, 'person_key').trim() === key);
  let undo: PersonUndo | undefined;
  if ('change' in edit) {
    const fold = peopleFold(cell(edit.row, 'display_name'));
    const current = byKey ?? rows.find(row => fold && [cell(row, 'display_name'), ...names(cell(row, 'aliases'))]
      .some(name => peopleFold(name) === fold));
    const { status, date_updated } = edit.change;
    const change: Record<string, string> = { status, date_updated };
    if (status === 'confirmed') {
      if (!episodePattern.test(edit.change.episode)) throw new Error('The follow episode is invalid.');
      change.episode = edit.change.episode;
    }
    const before = current ?? Object.fromEntries(peopleHeader.map(h => [h, cell(edit.row, h)]));
    const after = { ...before, ...change };
    if (current && header.length === table.header.length
      && Object.entries(change).every(([h, value]) => cell(current, h).trim() === value.trim())) return { bytes };
    rows = current ? rows.map(row => row === current ? after : row) : [...rows, after];
    undo = {
      key: cell(after, 'person_key').trim(),
      before: current ? Object.fromEntries(Object.keys(change).map(h => [h, cell(before, h).trim()])) : null,
      written: current ? change : after,
    };
  } else {
    const { before, written } = edit;
    const columns = before ? Object.keys(written) : [...new Set([...header, ...Object.keys(written)])];
    if (!byKey || columns.some(h => cell(byKey, h).trim() !== cell(written, h).trim())) return { bytes };
    rows = before ? rows.map(row => row === byKey ? { ...row, ...before } : row) : rows.filter(row => row !== byKey);
  }
  validatePeopleRows(rows);
  return { bytes: writeTable(header, rows, peopleLimit), ...(undo ? { undo } : {}) };
}
