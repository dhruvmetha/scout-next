import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const references = 'tests/stories/__screenshots__';
const browsers = ['chromium', 'webkit'];

test('every public component and indexed story has screenshot coverage', () => {
  const { entries } = JSON.parse(readFileSync('node_modules/.cache/scout-storybook/index.json', 'utf8'));
  const stories = Object.values(entries).filter((entry) => entry.type === 'story' && entry.subtype === 'story');
  assert.ok(stories.length, 'The Storybook catalogue has no stories.');

  const paths = new Set(stories.map(({ importPath }) => importPath));
  const expected = new Set(stories.flatMap(({ id }) =>
    browsers.map((browser) => `${references}/${id}-${browser}.png`)));
  const files = process.env.CI
    ? execFileSync('git', ['ls-files', '-z', '--', `${references}/`], { encoding: 'utf8' }).split('\0')
    : (existsSync(references) ? readdirSync(references).map((file) => `${references}/${file}`) : []);
  const images = new Set(files.filter((path) => path.endsWith('.png')));
  const failures = [];

  const components = globSync('src/ui/*.tsx').flatMap((path) =>
    Array.from(readFileSync(path, 'utf8').matchAll(/^export\s+function\s+([A-Z][\w$]*)/gm), ([, name]) => name));
  for (const name of ['FocusRing', ...components]) {
    if (!paths.has(`./tests/stories/${name}.stories.tsx`)) {
      failures.push(`Missing story for ${name}`);
    }
  }
  for (const path of expected) {
    if (!images.has(path) || !existsSync(path)) failures.push(`Missing reference: ${path}`);
  }
  for (const path of images) {
    if (!expected.has(path)) failures.push(`Reference has no indexed story/browser: ${path}`);
  }
  assert.equal(failures.length, 0, failures.join('\n'));
});
