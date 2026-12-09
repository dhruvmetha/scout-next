import { expect, test } from 'vitest';
import { scanClassicStorage } from '../../scripts/scan-classic-storage.mjs';

test('The storage scan records accesses to keys, including constants', () => {
  const source = `const label = 'scholar_example_label', key = 'scholar_example_key';
localStorage.getItem("displayMode");
localStorage.getItem(key);`;

  expect(scanClassicStorage(source).localStorage).toEqual({ displayMode: [2], scholar_example_key: [3] });
});
