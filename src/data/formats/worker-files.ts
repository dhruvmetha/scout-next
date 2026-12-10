import { hex } from '../git-blob';
import { isRecord, parseStrictJson } from '../json';

export function hasKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export function readObject(bytes: Uint8Array, cap: number, rejectDuplicates = false) {
  if (bytes.length > cap) throw new Error('Repository file exceeds its size limit');
  const text = decoder.decode(bytes);
  const doc: unknown = rejectDuplicates && text.trimStart().startsWith('{') ? parseStrictJson(text) : JSON.parse(text);
  if (!isRecord(doc)) throw new Error('Invalid repository document');
  return doc;
}

export function isStamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return false;
  const time = new Date(value);
  return Number.isFinite(time.getTime()) && time.toISOString().replace('.000Z', 'Z') === value;
}

export function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isLibraryId(value: unknown): value is string {
  return typeof value === 'string' && /^(?!up-)[a-z0-9][a-z0-9-]{0,199}$/.test(value);
}

export function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

const encoder = new TextEncoder();
export async function sha256(value: Uint8Array<ArrayBuffer> | string) {
  const hash = await crypto.subtle.digest('SHA-256', typeof value === 'string' ? encoder.encode(value) : value);
  return hex(new Uint8Array(hash));
}

function isList(value: unknown, cap: number): value is unknown[] {
  return Array.isArray(value) && value.length <= cap;
}

function activityText(value: unknown, max: number, min = 1): value is string {
  if (typeof value !== 'string' || !value.isWellFormed() || /(?![\u0080-\u009f])\p{Cc}/u.test(value)) return false;
  const length = Array.from(value).length;
  return length >= min && length <= max;
}

function uniqueField(entries: readonly Record<string, unknown>[], key: string) {
  return new Set(entries.map(entry => entry[key])).size === entries.length;
}

function hasCounts<Key extends string>(value: unknown, keys: readonly Key[]): value is Record<Key, number> {
  return hasKeys(value, keys) && Object.values(value).every(isCount);
}

type ActivityExample = { title: string; why: string };
type ActivityPerson = { key: string; name: string };

export function readActivity(bytes: Uint8Array) {
  const doc = readObject(bytes, 64 * 1024, true);
  const { format, window_days, added, turned_away: turned, examples, suggested, problems, people, generated_at: at } = doc;
  const v2 = format === 'scout-activity-v2';
  const fields = ['format', 'generated_at', 'window_days', 'added', 'turned_away', 'examples', 'suggested', 'problems'];
  if (!hasKeys(doc, v2 ? [...fields, 'people'] : fields) || (!v2 && format !== 'scout-activity-v1')
    || window_days !== 7 || !isStamp(at)) {
    throw new Error('Invalid activity snapshot');
  }
  if (!hasKeys(added, ['total', 'by_source']) || !isCount(added.total)) {
    throw new Error('Invalid activity additions');
  }
  const { total, by_source } = added;
  const sources = ['quickread', 'harvest', 'survey', 'manual', 'unknown'] as const;
  const additions = format === 'scout-activity-v1' && hasCounts(by_source, sources)
    ? { format, added: { total, by_source } } as const
    : format === 'scout-activity-v2' && hasCounts(by_source, [...sources, 'follow'])
      ? { format, added: { total, by_source } } as const
      : null;
  if (!additions || Object.values(additions.added.by_source).reduce((sum, count) => sum + count, 0) !== total
    || !hasKeys(turned, ['total', 'no_match', 'touches_only']) || !isCount(turned.total)
    || !isCount(turned.no_match) || !isCount(turned.touches_only) || turned.no_match + turned.touches_only !== turned.total) {
    throw new Error('Invalid activity counts');
  }
  if (!hasKeys(examples, ['added', 'turned_away']) || !isList(examples.added, Math.min(5, total))
    || !examples.added.every((e): e is ActivityExample & { id: string } =>
      hasKeys(e, ['id', 'title', 'why']) && isLibraryId(e.id) && activityText(e.title, 300) && activityText(e.why, 200))
    || !uniqueField(examples.added, 'id') || !isList(examples.turned_away, Math.min(5, turned.total))
    || !examples.turned_away.every((e): e is ActivityExample =>
      hasKeys(e, ['title', 'why']) && activityText(e.title, 300) && activityText(e.why, 200))) {
    throw new Error('Invalid activity examples');
  }
  const day = at.slice(0, 10);
  const weekAgo = new Date(Date.parse(day) - 7 * 86400000);
  if (!isList(suggested, 10) || !suggested.every((e): e is { name: string; level: 'probably' | 'definitely'; date: string } =>
    hasKeys(e, ['name', 'level', 'date']) && activityText(e.name, 120) && (e.level === 'probably' || e.level === 'definitely')
      && typeof e.date === 'string' && isStamp(e.date + 'T00:00:00Z') && e.date <= day && Date.parse(e.date) >= weekAgo.getTime())
    || !hasCounts(problems, ['failed_passes', 'waiting'])) {
    throw new Error('Invalid activity suggestions or problems');
  }
  const note = {
    generated_at: at, window_days, turned_away: { total: turned.total, no_match: turned.no_match, touches_only: turned.touches_only },
    examples: { added: examples.added, turned_away: examples.turned_away }, suggested, problems,
  } as const;
  if (additions.format === 'scout-activity-v2') {
    const person = (value: Record<string, unknown>): value is Record<string, unknown> & ActivityPerson =>
      typeof value.key === 'string' && value.key.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+){1,7}$/.test(value.key)
      && activityText(value.name, 120);
    if (!hasKeys(people, ['suggested', 'checks']) || !isList(people.suggested, 20) || !isList(people.checks, 20)
      || !people.suggested.every((e): e is ActivityPerson & { openalex: string; reason: string; papers: number } =>
        hasKeys(e, ['key', 'name', 'openalex', 'reason', 'papers']) && person(e)
        && typeof e.openalex === 'string' && /^(?:A\d{4,15})?$/.test(e.openalex) && activityText(e.reason, 200, 0) && isCount(e.papers))
      || !people.checks.every((e): e is ActivityPerson & { why: string } =>
        hasKeys(e, ['key', 'name', 'why']) && person(e) && activityText(e.why, 200, 0))
      || !uniqueField(people.suggested, 'key') || !uniqueField(people.checks, 'key')) {
      throw new Error('Invalid activity people');
    }
    return { ...note, ...additions, people: { suggested: people.suggested, checks: people.checks } };
  }
  return { ...note, ...additions };
}

const tasteFormat = {
  format: 'scout-taste-v1', recipe: 'cosine-contrast-weak-pass-v1', model: 'Qwen/Qwen3-Embedding-0.6B',
  revision: '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3', dim: 1024, preprocessing: 'qr-scholar-v1:document:512',
};
export type TasteFeedback = readonly [
  id: string, starred: string, passed: string, hidden: string, lists: readonly string[], reason: string, title: string, abstract: string,
];

export async function readTaste(bytes: Uint8Array, inputs: {
  now: number;
  feedback: readonly TasteFeedback[];
  papers: readonly { id: string; title: string; abstract: string }[];
  newest?: string;
}) {
  const doc = readObject(bytes, 4 * 1024 * 1024, true);
  const { generated_at, feedback_digest, counts, scores } = doc;
  if (!hasKeys(doc, [...Object.keys(tasteFormat), 'generated_at', 'feedback_digest', 'counts', 'scores'])
    || !Object.entries(tasteFormat).every(([key, value]) => doc[key] === value)
    || !isStamp(generated_at) || !isSha256(feedback_digest) || !hasKeys(counts, ['liked', 'not_for_me']) || !isRecord(scores)
    || !isCount(counts.liked) || !isCount(counts.not_for_me) || Math.max(counts.liked, counts.not_for_me) > 20000) {
    throw new Error('Invalid taste snapshot');
  }
  const rows = Object.entries(scores);
  const at = Date.parse(generated_at);
  if (at < inputs.now - 48 * 3600000 || at > inputs.now + 300000 || rows.length > 20000
    || (rows.length && Math.min(counts.liked, counts.not_for_me) < 3)) {
    throw new Error('Invalid taste snapshot bounds');
  }
  const scoresById = new Map<string, { hash: string; score: number }>();
  for (const [id, row] of rows) {
    if (!isLibraryId(id) || !isList(row, 2) || row.length !== 2 || !isSha256(row[0])
      || typeof row[1] !== 'number' || !Number.isFinite(row[1]) || Math.abs(row[1]) > 1) {
      throw new Error('Invalid taste score');
    }
    scoresById.set(id, { hash: row[0], score: row[1] });
  }
  const bound = await Promise.all(inputs.feedback.map(async ([id, starred, passed, hidden, lists, reason, title, abstract]) =>
    [id, starred, passed, hidden, lists, reason, await sha256(JSON.stringify([title, abstract]))]));
  if (await sha256(JSON.stringify(bound)) !== feedback_digest) throw new Error('Taste feedback changed');
  if (inputs.newest && generated_at < inputs.newest) return undefined;
  const matched = new Map<string, number>();
  await Promise.all(inputs.papers.map(async ({ id, title, abstract }) => {
    const score = scoresById.get(id);
    if (score && await sha256(JSON.stringify([title, abstract])) === score.hash) matched.set(id, score.score);
  }));
  return { generated_at, scores: matched };
}

export function encodeBase64Url(bytes: Uint8Array) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function decodeBase64Url(value: unknown, min: number, max = min) {
  if (typeof value !== 'string' || value.length > Math.ceil(max * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('Invalid sealed encoding');
  }
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
  if (bytes.length < min || bytes.length > max || encodeBase64Url(bytes) !== value) throw new Error('Invalid sealed encoding');
  return bytes;
}

export function importP256(point: Uint8Array<ArrayBuffer>) {
  return crypto.subtle.importKey('raw', point, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
}

export async function readSealingKey(bytes: Uint8Array) {
  const doc = readObject(bytes, 4096, true);
  if (!hasKeys(doc, ['schema', 'algorithm', 'key_id', 'public_key'])
    || doc.schema !== 1 || doc.algorithm !== 'P256-HKDF-SHA256-A256GCM') {
    throw new Error('Invalid worker sealing key');
  }
  const point = decodeBase64Url(doc.public_key, 65);
  const key_id = (await sha256(point)).slice(0, 32);
  if (doc.key_id !== key_id) throw new Error('Invalid worker sealing key id');
  return { key_id, key: await importP256(point) };
}
