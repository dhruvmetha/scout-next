import type { Paper } from '../catalog';
import { isRecord } from '../json';

type ListDefinition = {
  name: string;
  names: string[];
  created: string;
  at: string;
  interest: string | null;
  interests?: string[];
  deleted: boolean;
  restores?: string;
};

type ListDefinitions = Record<string, ListDefinition>;
type ListEdit = { was: ListDefinition | null; now: ListDefinition };

export const readingListsPath = 'reading_lists.json';
export const machineLanes: readonly string[] = ['Starting set', 'Near misses', 'Random picks'];
const cap = 512 * 1024;

function validName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.trim() === name && !name.includes('|')
    && !machineLanes.includes(name);
}

export function interestFields(interest: string | null, interests: readonly unknown[] | undefined) {
  if (!interests) return { interest };
  return {
    interest,
    interests: interests.every(value => typeof value === 'string') && (interests[0] || null) === interest
      ? [...new Set(interests)] : interest ? [interest] : [],
  };
}

export function readListDefinitions(text: string | null): ListDefinitions {
  const lists: ListDefinitions = {};
  Object.setPrototypeOf(lists, null);
  if (text === null) return lists;
  const bad = 'Invalid reading lists';
  if (new TextEncoder().encode(text).length > cap) throw new Error(bad);
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || parsed.schema !== 1 || !isRecord(parsed.lists)) throw new Error(bad);
  for (const [id, row] of Object.entries(parsed.lists)) {
    if (!id || id.length > 1000 || !isRecord(row)) throw new Error(bad);
    const { name, names, created, at, interest, interests, deleted, restores } = row;
    if (!validName(name) || !Array.isArray(names) || !names.every(validName) || !names.includes(name)
      || typeof created !== 'string' || !Number.isFinite(Date.parse(created))
      || typeof at !== 'string' || !Number.isFinite(Date.parse(at))
      || (interest !== null && typeof interest !== 'string') || typeof deleted !== 'boolean'
      || (restores !== undefined && (typeof restores !== 'string' || !restores || restores.length > 1000))) {
      throw new Error(bad);
    }
    lists[id] = {
      name, names: [...new Set(names)], created, at,
      ...interestFields(interest, Array.isArray(interests) ? interests : undefined),
      deleted, ...(restores === undefined ? {} : { restores }),
    };
  }
  return lists;
}

export function mergeListDefinitions(text: string | null, edits: ReadonlyMap<string, ListEdit>) {
  const lists = readListDefinitions(text);
  for (const [id, { was, now }] of edits) {
    const remote = lists[id];
    if (remote?.deleted) continue;
    const name = !was || now.name !== was.name ? now.name : remote?.name ?? now.name;
    if (!remote || name !== remote.name) {
      const ancestors = new Set<string>();
      for (let ancestor = (remote ?? now).restores; ancestor && !ancestors.has(ancestor); ancestor = lists[ancestor]?.restores) {
        ancestors.add(ancestor);
      }
      const prior = Object.entries(lists).find(([other, row]) => other !== id && !ancestors.has(other) && row.names.includes(name));
      if (prior) {
        const [other, row] = prior;
        if (remote || row.deleted || row.name !== name || row.created !== now.created) {
          throw new Error('That name belongs to another reading list');
        }
        const choice = now.interest || now.interests ? now : row;
        lists[other] = { ...row, ...interestFields(choice.interest, choice.interests ?? row.interests) };
        continue;
      }
    }
    if (!remote) {
      lists[id] = now;
      continue;
    }
    const choiceChanged = !was || now.interest !== was.interest || JSON.stringify(now.interests) !== JSON.stringify(was.interests);
    const [choice, fallback] = choiceChanged ? [now, remote] : [remote, now];
    lists[id] = {
      ...remote,
      name,
      names: [...new Set([...remote.names, ...now.names])],
      at: now.at > remote.at ? now.at : remote.at,
      ...interestFields(choice.interest, choice.interests ?? fallback.interests),
      deleted: !was || now.deleted !== was.deleted ? now.deleted : remote.deleted,
    };
  }
  const merged = JSON.stringify({ schema: 1, lists }) + '\n';
  if (new TextEncoder().encode(merged).length > cap) throw new Error('Reading lists are too large');
  return { lists, text: merged };
}

export function resolveListName(lists: ListDefinitions, name: string, id?: string): string | null {
  if (id === 'to-read') return 'To read';
  const row = id && Object.hasOwn(lists, id) ? lists[id] : undefined;
  if (row) return row.deleted ? null : row.name;
  const matches = Object.values(lists).filter(list => list.names.includes(name));
  if (matches.some(list => !list.deleted && list.name === name)) return name;
  const [live] = matches.filter(list => !list.deleted)
    .sort((a, b) => a.created.localeCompare(b.created) || a.name.localeCompare(b.name));
  return live ? live.name : matches.length ? null : name;
}

export function paperIsSaved(paper: Pick<Paper, 'is_starred' | 'user_lists'>, lists: ListDefinitions): boolean {
  return paper.is_starred === 'true' || (paper.user_lists ?? '').split('|').some(name =>
    name !== '' && !machineLanes.includes(name) && resolveListName(lists, name) !== null);
}
