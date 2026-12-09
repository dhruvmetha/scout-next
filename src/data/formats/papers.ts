import { readDelimited } from './delimited';

const metadataFile = 'papers_database.csv';
const stateFile = 'papers_state.csv';
const stateLimit = 4 * 1024 * 1024;
const machineColumns = ['arxiv_id', 'doi', 'source_ref', 'machine_strengths', 'machine_topics', 'machine_pdf_url'];
const ownerFields = [
  'is_read', 'is_starred', 'user_lists', 'user_notes', 'theme_groups', 'is_hidden',
  'pdf_url', 'match_strengths', 'topics_removed', 'pdf_removed', 'hide_reason', 'is_passed',
] as const;
const stateHeader = ['id', ...ownerFields];

type OwnerField = typeof ownerFields[number];
type PaperFields = Partial<Record<OwnerField, string>>;
type PaperRow = PaperFields & Record<string, string> & { id: string; title: string };

function ownerValue(fields: PaperFields | undefined, field: OwnerField) {
  return fields?.[field] || (field === 'is_read' || field === 'is_starred' ? 'false' : '');
}

function validId(id: string | undefined): id is string {
  return Boolean(id && id === id.trim());
}

export function readPaperPair(metadata: Uint8Array, state: Uint8Array | null) {
  const papers = readDelimited(metadata, metadataFile, 16 * 1024 * 1024);
  if (!papers.header.includes('id') || !papers.header.includes('title')) {
    throw new Error(metadataFile + ' needs id and title columns.');
  }
  if (!machineColumns.every((column) => papers.header.includes(column))
    || ownerFields.some((field) => papers.header.includes(field))) {
    throw new Error('Only paper layout 5 is supported.');
  }
  if (state === null) throw new Error(stateFile + ' is missing.');

  const live = readDelimited(state, stateFile, stateLimit);
  if (live.header[0] === 'orphan_id') throw new Error(stateFile + ' is a rollback archive.');
  if (live.header.length !== stateHeader.length || stateHeader.some((cell, index) => live.header[index] !== cell)) {
    throw new Error(stateFile + ' has an invalid header.');
  }
  const stateRows = new Map<string, Readonly<PaperFields>>();
  for (const { id, ...fields } of live.rows) {
    if (!validId(id) || stateRows.has(id)) throw new Error(stateFile + ' contains an invalid or repeated id.');
    stateRows.set(id, fields);
  }

  const ids = new Set<string>();
  const rows = papers.rows.flatMap<PaperRow>((paper) => {
    const { id, title } = paper;
    if (!id?.trim() || !title?.trim()) return [];
    if (ids.has(id)) throw new Error(metadataFile + ' contains a repeated id.');
    ids.add(id);
    const fields = Object.fromEntries(ownerFields.map((field) => [field, ownerValue(stateRows.get(id), field)]));
    return [{ ...paper, id, title, ...fields }];
  });
  return { layout: 5 as const, rows, state: stateRows };
}

function strengthEntries(text: string) {
  const entries = new Map<string, string>();
  for (const part of text.split('|')) {
    const separator = part.lastIndexOf('=');
    if (separator < 1) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name && value) entries.set(name, value);
  }
  return entries;
}

export function mergePaperEdits(
  pair: ReturnType<typeof readPaperPair>,
  baseline: ReadonlyMap<string, Readonly<PaperFields>>,
  edits: ReadonlyMap<string, Readonly<PaperFields>>,
  aliases: { interest: (name: string) => string; list?: (name: string) => string | null },
) {
  const rows = new Map(pair.state);
  const included = new Map<string, PaperFields>();
  const canon = aliases.interest;
  for (const [id, patch] of edits) {
    if (!validId(id)) throw new Error(stateFile + ' contains an invalid id.');
    const fields = { ...rows.get(id) };
    const applied: PaperFields = {};
    for (const field of ownerFields) {
      const value = patch[field];
      const before = ownerValue(baseline.get(id), field);
      if (value === undefined || ownerValue(patch, field) === before) continue;
      const remote = ownerValue(fields, field);
      applied[field] = value;
      if (field === 'user_lists' || field === 'theme_groups' || field === 'topics_removed') {
        const names = (cell: string) => cell.split('|')
          .map((name) => field === 'user_lists' ? name : name.trim()).filter(Boolean);
        const was = new Set(names(before));
        const now = new Set(names(value));
        const merged = names(remote).filter((name) => now.has(name) || !was.has(name));
        for (const name of now) {
          if (!was.has(name) && !merged.includes(name)) merged.push(name);
        }
        fields[field] = field === 'user_lists' && merged.length === now.size && merged.every((name) => now.has(name))
          ? value : merged.join('|');
      } else if (field === 'match_strengths') {
        const was = strengthEntries(before);
        const now = strengthEntries(value);
        if (remote === before && [...now.keys()].every((name) => canon(name) === name)) {
          fields[field] = value;
          continue;
        }
        const changed = [...new Set([...was.keys(), ...now.keys()])]
          .filter((name) => was.get(name) !== now.get(name))
          .sort((a, b) => Number(canon(a) === a) - Number(canon(b) === b));
        let merged = [...strengthEntries(remote)];
        const positions = new Map<string, number>();
        for (const name of changed) {
          const current = canon(name);
          const index = merged.findIndex(([key]) => canon(key) === current);
          if (index >= 0 && !positions.has(current)) positions.set(current, index);
          merged = merged.filter(([key]) => canon(key) !== current);
          const strength = now.get(name);
          if (strength !== undefined) {
            merged.splice(index >= 0 ? index : positions.get(current) ?? merged.length, 0, [current, strength]);
          }
        }
        fields[field] = merged.map(([name, strength]) => name + '=' + strength).join('|');
      } else {
        fields[field] = value;
      }
    }
    if (Object.keys(applied).length) {
      included.set(id, applied);
      rows.set(id, fields);
    }
  }

  const lines = [stateHeader.join(',')];
  const listName = aliases.list;
  for (const id of [...rows.keys()].sort()) {
    const fields = { ...rows.get(id) };
    if (listName && fields.user_lists) {
      fields.user_lists = [...new Set(fields.user_lists.split('|').filter(Boolean).map(listName).filter(Boolean))].join('|');
    }
    const cells = ownerFields.map((field) => {
      const value = ownerValue(fields, field);
      return value === ownerValue(undefined, field) ? '' : value;
    });
    if (cells.some(Boolean)) {
      lines.push([id, ...cells].map((cell) => /[",\r\n\uFEFF]|^ | $/.test(cell)
        ? '"' + cell.replaceAll('"', '""') + '"' : cell).join(','));
    }
  }
  const csv = lines.join('\r\n') + '\r\n';
  if (csv.includes('\0')) throw new Error(stateFile + ' contains NUL.');
  const bytes = new TextEncoder().encode(csv);
  if (bytes.length > stateLimit) throw new Error(stateFile + ' exceeds its size limit.');
  return { file: stateFile, bytes, included };
}
