import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const references = 'tests/stories/__screenshots__';
const browsers = ['chromium', 'webkit'];
const components = [
  'Stack', 'Cluster', 'Grid', 'Split', 'FocusRing', 'Button', 'IconButton', 'TextField', 'Chip',
  'AnchoredMenu', 'Sheet', 'Disclosure', 'UndoToast', 'LoadingState', 'EmptyState', 'ErrorState',
  'SortMenu', 'InterestPicker', 'FiltersPanel', 'SavePicker', 'DirectoryRow', 'PaperSection',
  'ViewSwitch', 'SplitView', 'ActionRow', 'PaperMedia', 'PaperPost',
];
const sources = {
  Stack: 'Layout.tsx', Cluster: 'Layout.tsx', Grid: 'Layout.tsx', Split: 'Layout.tsx',
  LoadingState: 'PageState.tsx', EmptyState: 'PageState.tsx', ErrorState: 'PageState.tsx',
  FocusRing: 'global.css',
};

test('every landed component and indexed story has tracked screenshot coverage', () => {
  const { entries } = JSON.parse(readFileSync('node_modules/.cache/scout-storybook/index.json', 'utf8'));
  const stories = Object.values(entries).filter((entry) => entry.type === 'story' && entry.subtype === 'story');
  assert.ok(stories.length, 'The Storybook catalogue has no stories.');

  const paths = new Set(stories.map(({ importPath }) => importPath));
  const expected = new Set(stories.flatMap(({ id }) =>
    browsers.map((browser) => `${references}/${id}-${browser}.png`)));
  const tracked = new Set(execFileSync('git', ['ls-files', '-z', '--', `${references}/`], { encoding: 'utf8' })
    .split('\0').filter((path) => path.endsWith('.png')));
  const failures = [];

  for (const name of components) {
    if (existsSync(`src/ui/${sources[name] ?? `${name}.tsx`}`) && !paths.has(`./tests/stories/${name}.stories.tsx`)) {
      failures.push(`Missing story for ${name}`);
    }
  }
  for (const path of expected) {
    if (!tracked.has(path) || !existsSync(path)) failures.push(`Missing tracked reference: ${path}`);
  }
  for (const path of tracked) {
    if (!expected.has(path)) failures.push(`Reference has no indexed story/browser: ${path}`);
  }
  assert.equal(failures.length, 0, failures.join('\n'));
});
