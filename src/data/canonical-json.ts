import { isRecord } from './json';

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + Array.from(value, canonicalJson).join(',') + ']';
  if (isRecord(value)) {
    const entries: [string, unknown][] = Object.entries(value);
    return '{' + entries.filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left < right ? -1 : right < left ? 1 : 0)
      .map(([key, item]) => JSON.stringify(key) + ':' + canonicalJson(item)).join(',') + '}';
  }
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return 'null';
  return JSON.stringify(value);
}
