import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import stylelint from 'stylelint';
import { expect, test, vi } from 'vitest';

// The first lint builds the TypeScript program; under a loaded machine that takes longer than the 5 s default.
vi.setConfig({ testTimeout: 30_000 });

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixtures = resolve(root, 'tests/rules/fixtures');
const eslint = new ESLint({ cwd: root, ignore: false });
const tokenRule = 'value-type-custom-property-required-list';

const cssCases = [
  ['hex colour', 'Bad.module.css', 2, tokenRule],
  ['RGB colour', 'Bad.module.css', 3, tokenRule],
  ['named colour', 'Bad.module.css', 4, tokenRule],
  ['font size', 'Bad.module.css', 5, tokenRule],
  ['padding', 'Bad.module.css', 6, tokenRule],
  ['border radius', 'Bad.module.css', 7, tokenRule],
  ['shadow', 'Bad.module.css', 8, tokenRule],
  ['duration', 'Bad.module.css', 9, tokenRule],
  ['raw fallback', 'BadFallback.module.css', 1, 'declaration-property-value-disallowed-list'],
  ['raw environment fallback', 'BadFallback.module.css', 2, 'declaration-property-value-disallowed-list'],
  ['off-scale breakpoint', 'BadBreakpoint.module.css', 1, 'media-feature-name-value-allowed-list'],
  ['container breakpoint', 'BadContainer.module.css', 1, 'at-rule-disallowed-list'],
  ['important', 'BadImportant.module.css', 1, 'declaration-no-important'],
  ['unknown token', 'BadVariable.module.css', 1, 'no-unknown-custom-properties'],
] as const;

const jsCases = [
  ['features/a/InlineStyle.tsx', 1, 'no-restricted-syntax'],
  ['features/a/InlineStyle.tsx', 2, 'no-restricted-syntax'],
  ['platform/reader/InlineStyle.ts', 1, 'no-restricted-syntax'],
  ['features/a/Html.tsx', 1, 'no-restricted-syntax'],
  ['features/a/Html.tsx', 4, 'no-restricted-syntax'],
  ['features/a/Html.tsx', 5, 'no-restricted-syntax'],
  ['data/React.ts', 1, 'boundaries/dependencies'],
  ['ui/ImportsData.tsx', 1, 'boundaries/dependencies'],
  ['ui/ImportsFeature.tsx', 1, 'boundaries/dependencies'],
  ['features/a/A.tsx', 1, 'boundaries/dependencies'],
  ['features/a/A.tsx', 4, 'no-restricted-syntax'],
  ['platform/ImportsUi.ts', 1, 'boundaries/dependencies'],
  ['tokens/ImportsPlatform.ts', 1, 'boundaries/dependencies'],
  ['features/a/ImportsSpike.mjs', 1, 'boundaries/dependencies'],
  ['app/Storage.ts', 1, 'no-restricted-syntax'],
  ['../spikes/example.ts', 2, 'no-restricted-globals'],
  ['features/a/BrowserApis.ts', 1, 'no-restricted-globals'],
  ['features/a/BrowserApis.ts', 2, 'no-restricted-globals'],
  ['features/a/BrowserApis.ts', 3, 'no-restricted-globals'],
  ['ui/Storage.ts', 1, 'no-restricted-globals'],
  ['ui/Storage.ts', 2, 'no-restricted-globals'],
  ['features/a/UnsafeCast.ts', 1, '@typescript-eslint/no-unsafe-type-assertion'],
  ['features/a/FloatingPromise.ts', 2, '@typescript-eslint/no-floating-promises'],
] as const;

async function cssMessages(file: string) {
  const { results } = await stylelint.lint({
    cwd: root,
    configFile: resolve(root, '.stylelintrc.json'),
    files: resolve(fixtures, 'src/ui', file),
  });
  expect(results).toHaveLength(1);
  return results.flatMap(({ warnings }) => warnings);
}

async function jsMessages(file: string) {
  const results = await eslint.lintFiles(resolve(fixtures, 'src', file));
  expect(results).toHaveLength(1);
  return results.flatMap(({ messages }) => messages);
}

test.each(cssCases)('Stylelint rejects %s in %s:%i with %s', async (_name, file, line, rule) => {
  expect(await cssMessages(file)).toContainEqual(expect.objectContaining({ line, rule }));
});

test.each(jsCases)('ESLint rejects %s:%i with %s', async (file, line, ruleId) => {
  expect(await jsMessages(file)).toContainEqual(expect.objectContaining({ line, ruleId }));
});

test('The CSS location check finds only the two misplaced files', () => {
  const result = spawnSync(process.execPath, [resolve(root, 'scripts/check-css-location.mjs')], {
    cwd: fixtures,
    encoding: 'utf8',
  });
  expect(result.status).toBe(1);
  expect(result.stderr.trim().split('\n').sort()).toEqual([
    'scout/css-location: src/features/a/x.css',
    'scout/css-module: src/ui/BadGlobal.css',
  ]);
});

test('Token-only CSS and its component pass', async () => {
  expect(await cssMessages('Good.module.css')).toEqual([]);
  expect(await jsMessages('ui/Good.tsx')).toEqual([]);
});

test('AbstractText can import KaTeX and its stylesheet', async () => {
  const [result] = await eslint.lintFiles('src/ui/AbstractText.tsx');
  expect(result?.messages).toEqual([]);
});

test('Another UI component cannot import KaTeX or its stylesheet', async () => {
  const [result] = await eslint.lintText(
    "void import('katex');\nvoid import('katex/dist/katex.min.css');",
    { filePath: 'src/ui/PaperSection.tsx' },
  );
  expect(result?.messages.map(({ ruleId }) => ruleId)).toEqual([
    'boundaries/dependencies', 'boundaries/dependencies',
  ]);
});
