export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class DuplicateJsonKeyError extends Error {}

export function parseStrictJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  // JSON.parse discards duplicates, including keys with equivalent escapes.
  const stack: (Set<unknown> | null)[] = [];
  let previous = '';
  for (const [token] of text.matchAll(/"(?:\\.|[^"\\])*"|[{}[\]:,]/g)) {
    if (token === '{') stack.push(new Set());
    else if (token === '[') stack.push(null);
    else if (token === '}' || token === ']') stack.pop();
    else if (token === ':' && previous.startsWith('"')) {
      const key: unknown = JSON.parse(previous);
      const keys = stack.at(-1);
      if (!keys || keys.has(key)) throw new DuplicateJsonKeyError('Duplicate repository field');
      keys.add(key);
    }
    previous = token;
  }
  return parsed;
}
