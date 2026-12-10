import type { Catalog, Paper } from './catalog';
import { dailyRows } from './daily-view';
import { mergeDailyLedgers, readDailyLedger, undoDailyValues, type DailyLedger } from './formats/daily';
import { machineLanes, resolveListName } from './formats/lists';
import type { openListMetadata } from './list-metadata';
import { nearestListId } from './list-order';

type Current = Parameters<typeof dailyRows>[1];
type Card = ReturnType<typeof dailyRows>['available'][number];
type Selection = Pick<Card, 'paper' | 'pool' | 'slot'>;
type Owner = { session: { readonly signal: AbortSignal }; epoch: number };
type OwnedCard = Card & Owner;
type CapturedCard = OwnedCard & { generation: string };
type Decision = DailyLedger['operations'][string];
type ListChange = Decision['delta']['lists'][number];
type Field = keyof Decision['delta']['fields'];
type Flag = NonNullable<Decision['delta']['fields'][Field]>['before'];
type Action = 'pass' | 'read' | 'swipe' | 'chooser';
type ListMetadata = Pick<Awaited<ReturnType<typeof openListMetadata>>, 'listMetadata' | 'updateListMetadata'>;
type Press = {
  id: string;
  action: Action;
  card: CapturedCard;
  field: Field;
  before: Flag;
  destination: ListChange | undefined;
};

export type DailyActionView = {
  owner: Owner | null;
  catalog: Catalog;
  current: Current;
  interest: string | null;
  selected: Selection | null;
};

export type CapturedDailyEdit = {
  readonly operationId: string;
  readonly card: OwnedCard & { generation?: string };
  readonly operation: Decision;
  readonly undo?: true;
  readonly restored?: {
    fields: Partial<Record<Field, string>>;
    lists: Record<string, boolean>;
  };
};

function sameCard(left: Selection | null, right: Selection) {
  return left?.paper === right.paper && left.slot === right.slot && left.pool === right.pool;
}

function flag(paper: Paper, field: Field): Flag {
  const value = paper[field];
  return value === 'false' || value === 'true' ? value : '';
}

function holdsList(lists: Catalog['lists'], memberships: string | undefined, name: string | null) {
  return name !== null && (memberships?.split('|').some(stored => resolveListName(lists, stored) === name) ?? false);
}

function stamp(date: Date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function mergeWithinCapacity(base: DailyLedger, edit: DailyLedger) {
  try {
    return mergeDailyLedgers(base, edit);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'Daily ledger exceeds 4 MiB') throw error;
  }
}

function canUndoTicks(ledger: DailyLedger, id: string) {
  const operation = ledger.operations[id];
  if (!operation?.delta.lists.some(change => change.after)) return true;
  // Toggling true to false adds a byte even when the tick changes no other data.
  const lists = operation.delta.lists.map(change => ({ ...change, after: false }));
  const operations = { ...ledger.operations, [id]: { ...operation, delta: { ...operation.delta, lists } } };
  return mergeWithinCapacity({ ...ledger, operations }, readDailyLedger(null)) !== undefined;
}

export function createDailyActions(metadata?: ListMetadata) {
  let view: DailyActionView | undefined;
  let ledger = readDailyLedger(null);
  let press: Press | undefined;
  let chooser: { press: Press; live: boolean } | undefined;
  const pending = new Map<string, CapturedDailyEdit>();

  function selectedCard(state: DailyActionView, open: boolean) {
    if (!state.owner || state.owner.session.signal.aborted || !state.current || !state.interest || !state.selected) return;
    const selection = state.selected;
    const { available, sections } = dailyRows(state.catalog, state.current, ledger, state.interest);
    const section = sections.find(row => row.interest === state.interest);
    if (!section) return;
    if (open) {
      if (state.current.blocked.includes(selection.pool) || !state.catalog.papers.some(row =>
        row.id === selection.paper && !row._goneRemote && row.is_hidden !== 'true')) return;
      const position = section.cards.findIndex(row => sameCard(selection, row));
      if (position < 0) return;
      return { ...selection, ...state.owner, generation: state.current.generation, day: state.current.day,
        interest: section.interest, position };
    }
    const card = available.find(row => row.interest === section.interest && sameCard(selection, row));
    if (card) return { ...card, ...state.owner, generation: state.current.generation };
  }

  function stillSelected(state: DailyActionView, card: CapturedCard, open = false) {
    const current = selectedCard(state, open);
    return current && current.session === card.session && current.epoch === card.epoch
      && current.generation === card.generation && current.day === card.day && current.interest === card.interest
      && current.position === card.position && sameCard(current, card);
  }

  function pressedPaper(state: DailyActionView, capture: Press) {
    if (!stillSelected(state, capture.card)) return;
    const paper = state.catalog.papers.find(row => row.id === capture.card.paper);
    if (paper && (capture.action === 'chooser' || flag(paper, capture.field) === capture.before)) return paper;
  }

  function reconcile(next: DailyActionView, remote?: DailyLedger) {
    const sameOwner = view?.owner?.session === next.owner?.session && view?.owner?.epoch === next.owner?.epoch;
    if (!sameOwner) {
      pending.clear();
      chooser = undefined;
      press = undefined;
      ledger = readDailyLedger(null);
      view = undefined;
    }
    if (next.owner && !next.owner.session.signal.aborted && remote) {
      const merged = mergeWithinCapacity(ledger, remote);
      if (!merged || (chooser && !canUndoTicks(merged, chooser.press.id))) return false;
      ledger = merged;
    }
    // The session supplies the effective catalogue, including edits still waiting to save.
    view = next;
    if (press && !pressedPaper(next, press)) press = undefined;
    if (chooser && !stillSelected(next, chooser.press.card, true)) chooser.live = false;
    return true;
  }

  function listChange(catalog: Catalog, paper: Paper, id: string): ListChange | undefined {
    const legacy = id.startsWith('legacy:');
    const alias = legacy || id === 'to-read';
    const definition = Object.hasOwn(catalog.lists, id) ? catalog.lists[id] : undefined;
    const name = resolveListName(catalog.lists, legacy ? id.slice(7) : definition?.name ?? '', id);
    if (!name || machineLanes.includes(name)) return;
    const stableId = alias ? Object.entries(catalog.lists).find(([, row]) => !row.deleted && row.name === name)?.[0] : id;
    const list = metadata?.listMetadata(name, stableId ?? (legacy ? undefined : id));
    if (legacy && !stableId && !list && !catalog.papers.some(row =>
      !row._goneRemote && holdsList(catalog.lists, row.user_lists, name))) return;
    const before = holdsList(catalog.lists, paper.user_lists, name);
    const added = before ? list?.added[paper.id] : undefined;
    return { id: stableId ?? id, name, before, after: !before, added_at: added ? stamp(new Date(added)) : null };
  }

  function decisionContext(card: CapturedCard) {
    const active = Object.entries(ledger.operations).filter(([id, decision]) =>
      decision.paper === card.paper && !ledger.undone.includes(id));
    const parents = new Set(active.map(([, decision]) => decision.predecessor));
    const predecessors = active.map(([id]) => id).sort();
    const { paper, pool, day, interest, slot, position } = card;
    return {
      paper, pool, card: { day, interest, slot, position }, at: stamp(new Date()),
      predecessor: predecessors.find(id => !parents.has(id)) ?? null, predecessors,
    };
  }

  function begin(action: Action) {
    if (!view || chooser) return;
    const card = selectedCard(view, false);
    const paper = view.catalog.papers.find(row => row.id === card?.paper);
    if (!card || !paper) return;
    const id = crypto.randomUUID();
    const field = action === 'read' ? 'is_read' : 'is_passed';
    press = {
      id, action, card, field, before: flag(paper, field),
      destination: action === 'swipe' ? listChange(view.catalog, paper, nearestListId(view.catalog, paper.id)) : undefined,
    };
    return id;
  }

  function patchPaper(paper: Paper, values: Parameters<typeof undoDailyValues>[2]) {
    if (!view) return;
    const catalog = view.catalog;
    view = { ...view, catalog: {
      ...catalog, papers: catalog.papers.map(row => row === paper ? { ...row, ...values } : row),
    } };
  }

  function applyList(paper: Paper, change: ListChange, lists: Catalog['lists']) {
    const names = (paper.user_lists ?? '').split('|').filter(name => name && resolveListName(lists, name) !== change.name);
    if (change.after) names.push(change.name);
    patchPaper(paper, { user_lists: names.join('|') });
  }

  function record(capture: Press, operation: Decision) {
    const held = chooser?.press === capture;
    let edit: DailyLedger;
    try {
      edit = readDailyLedger(JSON.stringify({ schema: 1, operations: { [capture.id]: operation }, undone: [] }));
    } catch (error) {
      if (error instanceof Error && error.message === 'Invalid Daily document') return;
      throw error;
    }
    const operations = held && pending.has(capture.id)
      ? Object.fromEntries(Object.entries(ledger.operations).filter(([id]) => id !== capture.id))
      : ledger.operations;
    const merged = mergeWithinCapacity({ ...ledger, operations }, edit);
    if (!merged || (held && !canUndoTicks(merged, capture.id))) return;

    ledger = merged;
    pending.set(capture.id, { operationId: capture.id, card: capture.card, operation });
    return capture.id;
  }

  function commit(id: string | undefined, swipe?: 'pass' | 'save') {
    const capture = press;
    if (!capture || capture.id !== id || !view) return;
    press = undefined;
    const paper = pressedPaper(view, capture);
    if (!paper) return;
    if (capture.action === 'chooser') {
      chooser = { press: capture, live: true };
      return id;
    }

    const kind = capture.action === 'swipe' ? swipe : capture.action;
    if (!kind) return;
    const delta: Decision['delta'] = { fields: {}, lists: [] };
    if (kind === 'save') {
      const original = capture.destination;
      if (!original) return;
      const current = listChange(view.catalog, paper, original.id);
      if (!current || current.before || current.before !== original.before) return;
      delta.lists.push({ ...original, id: current.id, name: current.name });
    } else {
      delta.fields[capture.field] = { before: capture.before, after: 'true' };
    }

    if (!record(capture, { ...decisionContext(capture.card), kind, delta })) return;
    const [change] = delta.lists;
    if (change) applyList(paper, change, view.catalog.lists);
    else patchPaper(paper, { [capture.field]: 'true' });
    return id;
  }

  function chooserChange(id: string | undefined, listId: string) {
    const open = chooser;
    if (!open?.live || open.press.id !== id || !view || !stillSelected(view, open.press.card, true)) return;
    const { catalog } = view;
    const paper = catalog.papers.find(row => row.id === open.press.card.paper);
    const change = paper && listChange(catalog, paper, listId);
    if (!paper || !change) return;

    const draft = pending.get(open.press.id)?.operation;
    const previous = draft?.delta.lists ?? [];
    const prior = previous.find(list => list.id === change.id
      || ((list.id === 'to-read' || list.id.startsWith('legacy:'))
        && resolveListName(catalog.lists, list.name, list.id) === change.name));
    const entry = prior ? { ...prior, after: change.after } : change;
    const lists = prior ? previous.map(list => list === prior ? entry : list) : [...previous, entry];
    const operation: Decision = {
      ...(draft ?? decisionContext(open.press.card)), kind: 'save', delta: { fields: {}, lists },
    };
    if (!record(open.press, operation)) return;
    applyList(paper, change, view.catalog.lists);
    return {
      undo() {
        if (chooser !== open || !pending.get(open.press.id)?.operation.delta.lists.includes(entry) || !view) return false;
        const paper = view.catalog.papers.find(row => row.id === open.press.card.paper);
        const current = paper && listChange(view.catalog, paper, listId);
        return current?.before === entry.after && chooserChange(id, listId) !== undefined;
      },
    };
  }

  function chooserClose(id: string | undefined) {
    const open = chooser;
    if (!open || open.press.id !== id || open.press.card.session.signal.aborted) return;
    chooser = undefined;
    const operation = pending.get(open.press.id)?.operation;
    if (operation?.delta.lists.some(change => change.before !== change.after)) return id;
  }

  async function undo(operationId: string) {
    if (!view?.owner || view.owner.session.signal.aborted || ledger.undone.includes(operationId)
      || !Object.hasOwn(ledger.operations, operationId)) return false;
    const operation = ledger.operations[operationId];
    if (!operation) return false;
    const merged = mergeWithinCapacity(ledger, { schema: 1, operations: {}, undone: [operationId] });
    if (!merged) return false;

    const card = pending.get(operationId)?.card ?? {
      ...view.owner, ...operation.card, paper: operation.paper, pool: operation.pool,
    };
    chooserClose(chooser?.press.id);
    ledger = merged;
    press = undefined;
    const paper = view.catalog.papers.find(row => row.id === card.paper && !row._goneRemote);
    let restored: CapturedDailyEdit['restored'];
    const dates: { id: string; name: string; at: string | null }[] = [];
    if (paper) {
      restored = { fields: {}, lists: {} };
      const definitions = view.catalog.lists;
      const values = undoDailyValues(operationId, ledger, paper, definitions);
      for (const field of ['is_read', 'is_passed'] as const) {
        if (operation.delta.fields[field]) restored.fields[field] = values[field] ?? '';
      }
      for (const change of operation.delta.lists) {
        const name = resolveListName(definitions, change.name, change.id);
        const holds = holdsList(definitions, values.user_lists, name);
        restored.lists[change.id] = holds;
        if (name && change.before && holds && !holdsList(definitions, paper.user_lists, name)) {
          dates.push({ id: change.id, name, at: change.added_at });
        }
      }
      patchPaper(paper, values);
      const live = dailyRows(view.catalog, view.current, ledger, card.interest).available.find(row =>
        row.day === card.day && row.interest === card.interest && sameCard(row, card));
      if (live) view = { ...view, interest: live.interest, selected: { paper: live.paper, pool: live.pool, slot: live.slot } };
    }
    pending.set(operationId, { operationId, card, operation, undo: true, ...(restored && { restored }) });
    if (metadata) {
      for (const { id, name, at } of dates) {
        const list = metadata.listMetadata(name, id.startsWith('legacy:') ? undefined : id);
        if (list) await metadata.updateListMetadata(list, { added: { [card.paper]: at } });
      }
    }
    return true;
  }

  function acknowledge(edit: CapturedDailyEdit) {
    if (chooser?.press.id !== edit.operationId && !edit.card.session.signal.aborted
      && pending.get(edit.operationId) === edit) pending.delete(edit.operationId);
  }

  return {
    begin, reconcile, commit, chooserChange, chooserClose, undo, acknowledge,
    getState() {
      // Backups include the open chooser because its ticks already changed the paper.
      const edits = [...pending.values()];
      return { view, ledger, pending: edits, sendable: edits.filter(edit => edit.operationId !== chooser?.press.id) };
    },
  };
}
