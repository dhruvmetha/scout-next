import { canonicalJson } from '../canonical-json';
import type { GitHubRequest } from '../github';
import { writePinned, type PinnedOperation } from '../pinned-write';
import { readingListsPath, readListDefinitions, resolveListName } from './lists';
import { readPaperPair, mergePaperEdits } from './papers';

const dailyFields = ['is_read', 'is_passed'] as const;
type Field = (typeof dailyFields)[number];
type Flag = '' | 'false' | 'true';
type PaperValues = Partial<Record<Field | 'user_lists', string>>;
type Definitions = ReturnType<typeof readListDefinitions>;

type DailyDecision = {
  paper: string;
  pool: string;
  kind: 'pass' | 'save' | 'read';
  at: string;
  predecessor: string | null;
  predecessors?: string[];
  card: { day: string; interest: string; slot: string; position: number };
  delta: {
    fields: Partial<Record<Field, { before: Flag; after: Flag }>>;
    lists: { id: string; name: string; before: boolean; after: boolean; added_at: string | null }[];
  };
};

export type DailyLedger = { schema: 1; operations: Record<string, DailyDecision>; undone: string[] };

const currentCap = 1024 * 1024;
const ledgerCap = 4 * currentCap;
const ledgerPath = 'daily_handled.json';
const metadataPath = 'papers_database.csv';
const statePath = 'papers_state.csv';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const hash = /^[0-9a-f]{64}$/;
const slot = /^[0-9a-f]{32}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid Daily document');
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function array(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)));
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

function validPaper(value: unknown): value is string {
  return matches(value, /^[a-z0-9][a-z0-9-]{0,199}$/) && !value.startsWith('up-');
}

function validDay(value: unknown): value is string {
  if (!matches(value, /^\d{4}-\d{2}-\d{2}$/) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

function validStamp(value: unknown): value is string {
  if (!matches(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/) || !validDay(value.slice(0, 10))) return false;
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString().replace('.000Z', 'Z') === value;
}

function validText(value: unknown, cap: number): value is string {
  if (typeof value !== 'string' || !value) return false;
  const points = Array.from(value);
  return points.length <= cap && points.every(char => char.charCodeAt(0) >= 32);
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function strictJson(text: string, cap: number): unknown {
  check(encoder.encode(text).length <= cap);
  const parsed: unknown = JSON.parse(text);
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}[\]:,]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) ?? [];
  const stack: (Set<unknown> | null)[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token === '{') stack.push(new Set());
    else if (token === '[') stack.push(null);
    else if (token === '}' || token === ']') stack.pop();
    else if (token.startsWith('"')) {
      if (tokens[index + 1] !== ':') continue;
      const key: unknown = JSON.parse(token);
      const seen = stack.at(-1);
      check(seen && !seen.has(key));
      seen.add(key);
    } else check(!/[.eE]/.test(token));
  }
  return parsed;
}

export async function readDailyCurrent(text: string) {
  const doc = strictJson(text, currentCap);
  exact(doc, ['schema', 'day', 'generated_at', 'generation', 'library_commit', 'handled_sha256', 'blocked', 'sections']);
  const { schema, day, generated_at, generation, library_commit, handled_sha256, blocked, sections } = doc;
  check(schema === 1 && validDay(day) && validStamp(generated_at) && matches(generation, hash)
    && matches(library_commit, /^[0-9a-f]{40}$/) && matches(handled_sha256, hash)
    && array(blocked) && blocked.every(value => matches(value, hash)) && array(sections));
  check(canonicalJson(blocked) === canonicalJson(sortedUnique(blocked)));
  const interests = new Set<string>();
  const papers = new Set<string>();
  const pools = new Set(blocked);
  const slots = new Set<string>();
  const current = {
    schema, day, generated_at, library_commit, handled_sha256, blocked,
    sections: sections.map(section => {
      exact(section, ['interest', 'level', 'cards']);
      const { interest, level, cards } = section;
      check(validText(interest, 400) && !interests.has(interest)
        && (level === 'definitely' || level === 'probably' || level === 'mildly' || level === 'maybe')
        && array(cards) && cards.length <= 10);
      interests.add(interest);
      return { interest, level, cards: cards.map(card => {
        exact(card, ['paper', 'pool', 'slot']);
        check(validPaper(card.paper) && matches(card.pool, hash) && matches(card.slot, slot)
          && !papers.has(card.paper) && !pools.has(card.pool) && !slots.has(card.slot));
        papers.add(card.paper);
        pools.add(card.pool);
        slots.add(card.slot);
        return { paper: card.paper, pool: card.pool, slot: card.slot };
      }) };
    }),
  };
  const bytes = encoder.encode(canonicalJson(current));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== generation) throw new Error('Invalid Daily generation');
  return { ...current, generation };
}

function validFlag(value: unknown): value is Flag {
  return value === '' || value === 'false' || value === 'true';
}

export function readDailyLedger(text: string | null): DailyLedger {
  if (text === null) return { schema: 1, operations: {}, undone: [] };
  const doc = strictJson(text, ledgerCap);
  exact(doc, ['schema', 'operations', 'undone']);
  check(doc.schema === 1 && record(doc.operations) && array(doc.undone) && doc.undone.every(id => matches(id, uuid)));
  const operations: DailyLedger['operations'] = {};
  for (const [id, value] of Object.entries(doc.operations)) {
    check(matches(id, uuid) && record(value));
    exact(value, ['paper', 'pool', 'kind', 'at', 'predecessor', 'card', 'delta',
      ...(Object.hasOwn(value, 'predecessors') ? ['predecessors'] : [])]);
    const { paper, pool, kind, at, predecessor, predecessors, card, delta } = value;
    check(validPaper(paper) && matches(pool, hash) && validStamp(at) && (kind === 'pass' || kind === 'save' || kind === 'read'));
    check(predecessor === null || (matches(predecessor, uuid) && predecessor !== id));
    let parents: string[] | undefined;
    if (predecessors !== undefined) {
      check(array(predecessors) && predecessors.every(parent => matches(parent, uuid))
        && canonicalJson(predecessors) === canonicalJson(sortedUnique(predecessors))
        && !predecessors.includes(id)
        && (predecessor === null || predecessors.includes(predecessor)));
      parents = predecessors;
    }
    exact(card, ['day', 'interest', 'slot', 'position']);
    const { day, interest, position } = card;
    check(validDay(day) && validText(interest, 400) && matches(card.slot, slot)
      && typeof position === 'number' && Number.isInteger(position) && position >= 0 && position < 10);
    exact(delta, ['fields', 'lists']);
    check(record(delta.fields) && array(delta.lists));
    const fields: DailyDecision['delta']['fields'] = {};
    for (const [field, change] of Object.entries(delta.fields)) {
      check(field === 'is_read' || field === 'is_passed');
      exact(change, ['before', 'after']);
      check(validFlag(change.before) && validFlag(change.after));
      fields[field] = { before: change.before, after: change.after };
    }
    const ids = new Set<string>();
    const lists = delta.lists.map(change => {
      exact(change, ['id', 'name', 'before', 'after', 'added_at']);
      const { id, name, before, after, added_at } = change;
      check(validText(id, 200) && !ids.has(id) && validText(name, 200)
        && typeof before === 'boolean' && typeof after === 'boolean' && (added_at === null || validStamp(added_at)));
      ids.add(id);
      return { id, name, before, after, added_at };
    });
    operations[id] = { paper, pool, kind, at, predecessor, ...(parents === undefined ? {} : { predecessors: parents }),
      card: { day, interest, slot: card.slot, position }, delta: { fields, lists } };
  }
  return { schema: 1, operations, undone: sortedUnique(doc.undone) };
}

export function mergeDailyLedgers(left: DailyLedger, right: DailyLedger): DailyLedger {
  const operations = { ...left.operations };
  for (const [id, decision] of Object.entries(right.operations)) {
    if (Object.hasOwn(operations, id) && canonicalJson(operations[id]) !== canonicalJson(decision)) {
      throw new Error('Conflicting Daily decision');
    }
    operations[id] = decision;
  }
  return { schema: 1, operations, undone: sortedUnique([...left.undone, ...right.undone]) };
}

function matchingListNames(names: Set<string>, name: string, definitions: Definitions) {
  return Array.from(names).filter(stored => resolveListName(definitions, stored) === name);
}

export function undoDailyValues(id: string, ledger: DailyLedger, values: PaperValues, definitions: Definitions): PaperValues {
  const decision = Object.hasOwn(ledger.operations, id) ? ledger.operations[id] : undefined;
  if (!decision) return values;
  const ancestors = new Set([id, ...decision.predecessors ?? []]);
  for (let previous = decision.predecessor; previous && !ancestors.has(previous); previous = ledger.operations[previous]?.predecessor ?? null) {
    ancestors.add(previous);
  }
  const active = Object.entries(ledger.operations)
    .filter(([id, other]) => !ancestors.has(id) && other.pool === decision.pool && !ledger.undone.includes(id))
    .map(([, other]) => other);

  const next = { ...values };
  for (const field of dailyFields) {
    const change = decision.delta.fields[field];
    if (change && (values[field] || '') === change.after && !active.some(other => Object.hasOwn(other.delta.fields, field))) {
      next[field] = change.before;
    }
  }
  const names = new Set(values.user_lists?.split('|').filter(Boolean));
  for (const change of decision.delta.lists) {
    const name = resolveListName(definitions, change.name, change.id);
    if (!name || active.some(other => other.delta.lists.some(list => list.id === change.id))) continue;
    const matching = matchingListNames(names, name, definitions);
    if ((matching.length > 0) !== change.after || change.before === change.after) continue;
    if (change.before) names.add(name);
    else for (const stored of matching) names.delete(stored);
    next.user_lists = [...names].join('|');
  }
  return next;
}

export async function saveDailyBundle(edit: DailyLedger, git: GitHubRequest, signal: AbortSignal): Promise<void> {
  const operation: PinnedOperation<undefined, DailyLedger> = {
    target: { repo: 'synthetic/private-papers', branch: 'main' },
    signal,
    message: 'Save Daily decisions',
    maxAttempts: 3,
    baseline: undefined,
    local: readDailyLedger(JSON.stringify(edit)),
    checkOwnership() { signal.throwIfAborted(); },
    acknowledge() {},
    async merge(read, _baseline, captured) {
      const [metadata, state, handled, lists] = await Promise.all([
        read(metadataPath), read(statePath), read(ledgerPath), read(readingListsPath),
      ]);
      if (!metadata) throw new Error('Missing paper metadata');
      const pair = readPaperPair(metadata.bytes, state?.bytes ?? null);
      const definitions = readListDefinitions(lists?.text ?? null);
      const remote = readDailyLedger(handled?.text ?? null);
      const merged = mergeDailyLedgers(remote, captured);
      const undone = new Set(merged.undone);
      const edits = new Map<string, PaperValues>();

      for (const [id, decision] of Object.entries(captured.operations)) {
        if (Object.hasOwn(remote.operations, id) || undone.has(id)) continue;
        const values = { ...pair.state.get(decision.paper), ...edits.get(decision.paper) };
        for (const field of dailyFields) {
          const change = decision.delta.fields[field];
          if (change && change.before !== change.after) values[field] = change.after;
        }
        const names = new Set(values.user_lists?.split('|').filter(Boolean));
        for (const change of decision.delta.lists) {
          const name = resolveListName(definitions, change.name, change.id);
          if (!name || change.before === change.after) continue;
          for (const stored of matchingListNames(names, name, definitions)) names.delete(stored);
          if (change.after) names.add(name);
          values.user_lists = [...names].join('|');
        }
        edits.set(decision.paper, values);
      }
      for (const id of captured.undone) {
        const decision = remote.operations[id];
        if (!decision || remote.undone.includes(id)) continue;
        const values = edits.get(decision.paper) ?? pair.state.get(decision.paper) ?? {};
        edits.set(decision.paper, undoDailyValues(id, merged, values, definitions));
      }

      const paper = mergePaperEdits(pair, pair.state, edits, {
        interest: name => name,
        list: name => resolveListName(definitions, name),
      });
      const content = canonicalJson(merged);
      check(encoder.encode(content).length <= ledgerCap);
      return [{ path: paper.file, content: decoder.decode(paper.bytes) }, { path: ledgerPath, content }];
    },
    async confirms(read, files) {
      const matches = await Promise.all(files.map(async ({ path, content }) => {
        const expected = encoder.encode(content);
        const actual = (await read(path))?.bytes;
        return actual?.length === expected.length && actual.every((byte, index) => byte === expected[index]);
      }));
      return matches.every(Boolean);
    },
  };
  await writePinned(operation, git);
}
