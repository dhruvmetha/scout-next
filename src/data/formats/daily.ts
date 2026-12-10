import { canonicalJson } from '../canonical-json';
import { hex } from '../git-blob';
import type { GitHubRequest } from '../github';
import { DuplicateJsonKeyError, isRecord, parseStrictJson } from '../json';
import { definitionFor } from '../list-metadata';
import {
  acknowledgePaperEdit, checkPaperEditOwner, guardPaperPublication, mergeCapturedPaperEdit, paperEditListId,
  paperEditWritten, writePaperEdit, type CapturedPaperEdit,
} from '../paper-actions';
import { writePinned, type PinnedOperation } from '../pinned-write';
import { readingListsPath, readListDefinitions, resolveListName } from './lists';
import { readPaperPair, mergePaperEdits } from './papers';
import { hasKeys, isLibraryId, isSha256, isStamp } from './worker-files';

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
const slot = /^[0-9a-f]{32}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid Daily document');
}

function array(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

function validDay(value: unknown): value is string {
  if (!matches(value, /^\d{4}-\d{2}-\d{2}$/) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

function validText(value: unknown, cap: number): value is string {
  if (typeof value !== 'string' || !value) return false;
  const points = Array.from(value);
  return points.length <= cap && points.every(char => char.charCodeAt(0) >= 32);
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function readDailyJson(text: string, cap: number): unknown {
  check(encoder.encode(text).length <= cap);
  let parsed: unknown;
  try {
    parsed = parseStrictJson(text);
  } catch (error) {
    if (error instanceof DuplicateJsonKeyError) check(false);
    throw error;
  }
  check(!/\d[.eE]/.test(text.replace(/"(?:\\.|[^"\\])*"/g, '')));
  return parsed;
}

export async function readDailyCurrent(text: string) {
  const doc = readDailyJson(text, currentCap);
  check(hasKeys(doc, ['schema', 'day', 'generated_at', 'generation', 'library_commit', 'handled_sha256', 'blocked', 'sections']));
  const { schema, day, generated_at, generation, library_commit, handled_sha256, blocked, sections } = doc;
  check(schema === 1 && validDay(day) && isStamp(generated_at) && isSha256(generation)
    && matches(library_commit, /^[0-9a-f]{40}$/) && isSha256(handled_sha256)
    && array(blocked) && blocked.every(isSha256) && array(sections));
  check(canonicalJson(blocked) === canonicalJson(sortedUnique(blocked)));
  const interests = new Set<string>();
  const papers = new Set<string>();
  const pools = new Set(blocked);
  const slots = new Set<string>();
  const current = {
    schema, day, generated_at, library_commit, handled_sha256, blocked,
    sections: sections.map(section => {
      check(hasKeys(section, ['interest', 'level', 'cards']));
      const { interest, level, cards } = section;
      check(validText(interest, 400) && !interests.has(interest)
        && (level === 'definitely' || level === 'probably' || level === 'mildly' || level === 'maybe')
        && array(cards) && cards.length <= 10);
      interests.add(interest);
      return { interest, level, cards: cards.map(card => {
        check(hasKeys(card, ['paper', 'pool', 'slot']));
        check(isLibraryId(card.paper) && isSha256(card.pool) && matches(card.slot, slot)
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
  if (hex(new Uint8Array(digest)) !== generation) throw new Error('Invalid Daily generation');
  return { ...current, generation };
}

function validFlag(value: unknown): value is Flag {
  return value === '' || value === 'false' || value === 'true';
}

export function readDailyLedger(text: string | null): DailyLedger {
  if (text === null) return { schema: 1, operations: {}, undone: [] };
  const doc = readDailyJson(text, ledgerCap);
  check(hasKeys(doc, ['schema', 'operations', 'undone']));
  check(doc.schema === 1 && isRecord(doc.operations) && array(doc.undone) && doc.undone.every(id => matches(id, uuid)));
  const operations: DailyLedger['operations'] = {};
  for (const [id, value] of Object.entries(doc.operations)) {
    check(matches(id, uuid) && isRecord(value));
    check(hasKeys(value, ['paper', 'pool', 'kind', 'at', 'predecessor', 'card', 'delta',
      ...(Object.hasOwn(value, 'predecessors') ? ['predecessors'] : [])]));
    const { paper, pool, kind, at, predecessor, predecessors, card, delta } = value;
    check(isLibraryId(paper) && isSha256(pool) && isStamp(at) && (kind === 'pass' || kind === 'save' || kind === 'read'));
    check(predecessor === null || (matches(predecessor, uuid) && predecessor !== id));
    let parents: string[] | undefined;
    if (predecessors !== undefined) {
      check(array(predecessors) && predecessors.every(parent => matches(parent, uuid))
        && canonicalJson(predecessors) === canonicalJson(sortedUnique(predecessors))
        && !predecessors.includes(id)
        && (predecessor === null || predecessors.includes(predecessor)));
      parents = predecessors;
    }
    check(hasKeys(card, ['day', 'interest', 'slot', 'position']));
    const { day, interest, position } = card;
    check(validDay(day) && validText(interest, 400) && matches(card.slot, slot)
      && typeof position === 'number' && Number.isInteger(position) && position >= 0 && position < 10);
    check(hasKeys(delta, ['fields', 'lists']));
    check(isRecord(delta.fields) && array(delta.lists));
    const fields: DailyDecision['delta']['fields'] = {};
    for (const [field, change] of Object.entries(delta.fields)) {
      check(field === 'is_read' || field === 'is_passed');
      check(hasKeys(change, ['before', 'after']));
      check(validFlag(change.before) && validFlag(change.after));
      fields[field] = { before: change.before, after: change.after };
    }
    const ids = new Set<string>();
    const lists = delta.lists.map(change => {
      check(hasKeys(change, ['id', 'name', 'before', 'after', 'added_at']));
      const { id, name, before, after, added_at } = change;
      check(validText(id, 200) && !ids.has(id) && validText(name, 200)
        && typeof before === 'boolean' && typeof after === 'boolean' && (added_at === null || isStamp(added_at)));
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
  const ledger: DailyLedger = { schema: 1, operations, undone: sortedUnique([...left.undone, ...right.undone]) };
  if (encoder.encode(canonicalJson(ledger)).length > ledgerCap) throw new Error('Daily ledger exceeds 4 MiB');
  return ledger;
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
    if (!name || active.some(other => other.delta.lists.some(list => resolveListName(definitions, list.name, list.id) === name))) continue;
    const matching = matchingListNames(names, name, definitions);
    if ((matching.length > 0) !== change.after || change.before === change.after) continue;
    if (change.before) names.add(name);
    else for (const stored of matching) names.delete(stored);
    next.user_lists = [...names].join('|');
  }
  return next;
}

type CapturedDailyEdit = {
  readonly operationId: string;
  readonly card: { readonly session: { readonly signal: AbortSignal } };
  operation: DailyDecision;
  readonly undo?: true;
  restored?: { fields: Partial<Record<Field, string>>; lists: Record<string, boolean> };
};

type Pairing = {
  target: CapturedPaperEdit['target'];
  paperEdits?: readonly CapturedPaperEdit[];
  session?: Parameters<typeof writePaperEdit>[0];
  vault?: Parameters<typeof writePaperEdit>[3];
  canonicalInterest?: Parameters<typeof mergeCapturedPaperEdit>[3];
  definitionsPending?: () => boolean;
  chooserOpen?: () => boolean;
};

const acknowledgedDaily = new WeakSet<CapturedDailyEdit>();
const unconfirmedDaily = new WeakMap<AbortSignal, Set<string>>();

export async function saveDailyBundle(
  edit: DailyLedger | readonly CapturedDailyEdit[] | Map<string, CapturedDailyEdit>,
  git: GitHubRequest, signal: AbortSignal, pairing?: Pairing,
): Promise<void> {
  const ledgerInput = 'schema' in edit;
  const legacy = ledgerInput && pairing === undefined;
  if (!ledgerInput && !pairing) throw new Error('Fixture target is required');
  const target = pairing?.target ?? { repo: 'synthetic/private-papers', branch: 'main' };
  const paperEdits = [...pairing?.paperEdits ?? []];
  const paperWrites = paperEdits.filter(edit => !paperEditWritten(edit));
  const listEdits = paperEdits.filter(edit => edit.listId);
  const session = pairing?.session;
  if (listEdits.length && session?.signal !== signal) throw new Error('Fixture session changed');
  const interest = pairing?.canonicalInterest ?? (name => name);
  const local: DailyLedger = ledgerInput ? edit : { schema: 1, operations: {}, undone: [] };
  const sent = ledgerInput ? [] : [...(edit instanceof Map ? edit.values() : edit)].filter(entry => !acknowledgedDaily.has(entry));
  for (const entry of sent) {
    if (entry.card.session.signal !== signal) throw new Error('Fixture session changed');
    local.operations[entry.operationId] = entry.operation;
    if (entry.undo) local.undone.push(entry.operationId);
  }
  for (const paperEdit of paperEdits) checkPaperEditOwner(paperEdit, signal, target);
  const publication = guardPaperPublication(git, () => {
    if (pairing?.chooserOpen?.()) throw new Error('Finish choosing your lists to save');
    if (pairing?.definitionsPending?.()) throw new Error('List definitions are pending');
  });
  const replay = unconfirmedDaily.get(signal) ?? new Set<string>();
  const applied = new Set<string>();
  let published = local.operations;
  const operation: PinnedOperation<undefined, DailyLedger> = {
    target,
    signal,
    message: 'Save Daily decisions',
    maxAttempts: 3,
    baseline: undefined,
    local: readDailyLedger(JSON.stringify(local)),
    checkOwnership() {
      signal.throwIfAborted();
      publication.beforeRef();
    },
    acknowledge() {
      for (const id of [...Object.keys(local.operations), ...local.undone]) replay.delete(id);
      for (const entry of sent) {
        const saved = published[entry.operationId];
        if (saved) {
          if (entry.restored) {
            const ids = new Map(entry.operation.delta.lists.map(({ id }, index) => [id, saved.delta.lists[index]?.id]));
            const lists = Object.fromEntries(Object.entries(entry.restored.lists).map(([id, value]) => [ids.get(id) ?? id, value]));
            entry.restored = { ...entry.restored, lists };
          }
          entry.operation = saved;
        }
        acknowledgedDaily.add(entry);
        if (edit instanceof Map && edit.get(entry.operationId) === entry) edit.delete(entry.operationId);
      }
      for (const paperEdit of paperWrites) acknowledgePaperEdit(paperEdit);
    },
    async merge(read, _baseline, submitted) {
      const [metadata, state, handled, lists] = await Promise.all([
        read(metadataPath), read(statePath), read(ledgerPath), read(readingListsPath),
      ]);
      publication.prepare();
      if (!metadata) throw new Error('Missing paper metadata');
      const metadataBytes = metadata.bytes;
      let pair = readPaperPair(metadataBytes, state?.bytes ?? null);
      const definitions = readListDefinitions(lists?.text ?? null);
      const remote = readDailyLedger(handled?.text ?? null);
      const captured = legacy ? submitted : readDailyLedger(JSON.stringify({
        ...submitted, operations: Object.fromEntries(Object.entries(submitted.operations).map(([id, decision]) => {
          const saved = remote.operations[id];
          if (saved && canonicalJson(saved) === canonicalJson(decision)) return [id, saved];
          const lists = decision.delta.lists.map((change, index) => {
            if (Object.hasOwn(definitions, change.id)) return change;
            const name = resolveListName(definitions, change.name, change.id);
            const previous = saved?.delta.lists[index];
            const resolved = previous?.name === change.name ? previous.id : name && definitionFor(definitions, name)?.[0];
            if (!resolved && change.id !== 'to-read' && !change.id.startsWith('legacy:')) throw new Error('List definitions are pending');
            return resolved ? { ...change, id: resolved } : change;
          });
          return [id, { ...decision, delta: { ...decision.delta, lists } }];
        })),
      }));
      let deferred = paperWrites;
      for (const paperEdit of paperWrites) {
        const id = paperEditListId(definitions, paperEdit);
        if (paperEdit.change.list && (!id || definitions[id]?.created !== paperEdit.change.list.created)) {
          throw new Error('List definitions are pending');
        }
      }
      function applyDeferred() {
        const waiting = new Set<string>();
        deferred = deferred.filter(edit => {
          if (!waiting.has(edit.paperId)) {
            const paper = mergeCapturedPaperEdit(pair, definitions, edit, interest);
            if (paper) {
              pair = readPaperPair(metadataBytes, paper.bytes);
              return false;
            }
          }
          waiting.add(edit.paperId);
          return true;
        });
      }
      applyDeferred();
      const merged = mergeDailyLedgers(remote, captured);
      const undone = new Set(merged.undone);
      const edits = new Map<string, PaperValues>();
      const aliases = { interest, list: (name: string) => resolveListName(definitions, name) };
      function reconcileDeferred(paperId: string) {
        if (!deferred.some(edit => edit.paperId === paperId)) return;
        // A Daily delta can satisfy the baseline of an ordinary edit before the next decision.
        pair = readPaperPair(metadataBytes, mergePaperEdits(pair, pair.state, edits, aliases).bytes);
        edits.clear();
        applyDeferred();
      }
      applied.clear();
      for (const [id, decision] of Object.entries(captured.operations)) {
        if (undone.has(id) || (Object.hasOwn(remote.operations, id) && !replay.has(id))) continue;
        applied.add(id);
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
        reconcileDeferred(decision.paper);
      }
      for (const id of captured.undone) {
        const decision = remote.operations[id];
        if (!decision || (remote.undone.includes(id) && !replay.has(id))) continue;
        applied.add(id);
        const values = edits.get(decision.paper) ?? pair.state.get(decision.paper) ?? {};
        edits.set(decision.paper, undoDailyValues(id, merged, values, definitions));
        reconcileDeferred(decision.paper);
      }

      if (deferred.length) throw new Error('Paper action is stale');
      const paper = mergePaperEdits(pair, pair.state, edits, aliases);
      const content = canonicalJson(merged);
      check(encoder.encode(content).length <= ledgerCap);
      published = captured.operations;
      return [{ path: paper.file, content: decoder.decode(paper.bytes) }, { path: ledgerPath, content }];
    },
    async confirms(read, files) {
      // A ledger entry alone cannot acknowledge its paper delta, including on a later save.
      for (const id of applied) replay.add(id);
      if (replay.size) unconfirmedDaily.set(signal, replay);
      const matches = await Promise.all(files.map(async ({ path, content }) => {
        const expected = encoder.encode(content);
        const actual = (await read(path))?.bytes;
        return actual?.length === expected.length && actual.every((byte, index) => byte === expected[index]);
      }));
      return matches.every(Boolean);
    },
  };
  if (legacy || Object.keys(local.operations).length || local.undone.length || paperWrites.length) {
    await writePinned(operation, publication.request);
  }
  if (session) for (const edit of listEdits) await writePaperEdit(session, edit, interest, pairing.vault);
}
