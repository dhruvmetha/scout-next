import { readDelimited } from './delimited';

type Row = Readonly<Record<string, string>>;
type Table = { header: readonly string[]; rows: readonly Row[] };

const interestsFile = 'interests_database.csv';
const peopleFile = 'people_database.csv';
const interestsLimit = 2 * 1024 * 1024;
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

export function readInterests(bytes: Uint8Array): Table {
  const { header, rows } = readDelimited(bytes, interestsFile, interestsLimit);
  if (!header.includes('interest_name') || !header.includes('status')) {
    throw new Error(`${interestsFile} is missing a required column.`);
  }
  return { header, rows: rows.filter(row => cell(row, 'interest_name').trim()) };
}

function interestNames(rows: readonly Row[]) {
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

export function mergeInterests(
  bytes: Uint8Array, edits: readonly { before: Row | null; after: Row }[],
) {
  const { header, rows } = readInterests(bytes);
  const owners = interestNames(rows);
  const merged = new Map(rows.map(row => [row, { ...row }]));
  const added: Row[] = [];
  for (const { before, after } of edits) {
    const name = cell(after, 'interest_name').trim();
    const oldName = cell(before, 'interest_name').trim();
    const remote = before ? owners.get(oldName.toLowerCase()) : undefined;
    const renamed = before !== null && name !== oldName;
    if (!before || renamed) {
      if (!name || /[|,]/.test(name) || name.length > 120) throw new Error('The interest name is invalid.');
      const owner = owners.get(name.toLowerCase());
      if (owner && owner !== remote) throw new Error(`The interest name "${name}" is already in use.`);
    }
    if (renamed && !header.includes('aliases')) throw new Error('The directory cannot keep old interest names.');

    const row = (remote && merged.get(remote)) ?? Object.fromEntries(header.map(column => [column, '']));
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
          return owner ? part.replace(alias, () => cell(owner, 'interest_name').trim()) : part;
        }).join(',');
      } else {
        row[column] = value;
      }
    }
    if (renamed) {
      const aliases = new Set([...names(cell(row, 'aliases')), oldName, cell(remote ?? null, 'interest_name').trim()]);
      row.aliases = [...aliases].filter(alias => alias && alias.toLowerCase() !== name.toLowerCase()).join('|');
    }
  }
  const final = [...merged.values(), ...added];
  interestNames(final);
  return writeTable(header, final, interestsLimit);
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

function foldPerson(name: string) {
  const parts = name.normalize('NFKD').replace(/['`‘’ʼ]|\P{ASCII}/gu, '')
    .toLowerCase().split(/[^a-z0-9]+/).filter(part => part && !['jr', 'sr', 'ii', 'iii', 'iv'].includes(part));
  return parts.length >= 3 ? `${parts[0] ?? ''} ${parts.at(-1) ?? ''}` : parts.join(' ');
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
    const fold = foldPerson(cell(edit.row, 'display_name'));
    const current = byKey ?? rows.find(row => fold && [cell(row, 'display_name'), ...names(cell(row, 'aliases'))]
      .some(name => foldPerson(name) === fold));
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
