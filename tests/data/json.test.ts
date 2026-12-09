import { expect, test } from 'vitest';
import { parseStrictJson } from '../../src/data/json';

test.each([
  '[{"a":1,"a":2}]',
  '{"a":1,"\\u0061":2}',
])('rejects duplicate keys in %s', (text) => {
  expect(() => parseStrictJson(text)).toThrow();
});
