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

  // The focus ring is CSS only, so it has a story without a component file.
  if (!paths.has('./tests/stories/FocusRing.stories.tsx')) failures.push('Missing story file for the focus ring');
  // One story file per component file; every exported component must appear in it.
  for (const path of globSync('src/ui/*.tsx')) {
    const story = `tests/stories/${path.slice('src/ui/'.length, -'.tsx'.length)}.stories.tsx`;
    if (!paths.has(`./${story}`)) {
      failures.push(`Missing story file ${story}`);
      continue;
    }
    const source = readFileSync(path, 'utf8');
    const used = readFileSync(story, 'utf8');
    for (const [, name] of source.matchAll(/^export\s+function\s+([A-Z][\w$]*)/gm)) {
      // Storybook renders the meta component when no custom renderer is supplied.
      const defaultRender = !/\brender\s*:/.test(used) && new RegExp(`\\bcomponent\\s*:\\s*${name}\\b`).test(used);
      if (!defaultRender && !new RegExp(`<${name}[\\s/>]`).test(used)) failures.push(`${story} never renders ${name}`);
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
