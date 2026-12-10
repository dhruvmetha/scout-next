import { resolve } from 'node:path';
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import boundaries from 'eslint-plugin-boundaries';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import testingLibrary from 'eslint-plugin-testing-library';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const root = import.meta.dirname;
const fixtureRoot = 'tests/rules/fixtures';
const sourceRoots = ['src', `${fixtureRoot}/src`];
const modules = '**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}';
const sourceFiles = sourceRoots.map((path) => `${path}/${modules}`);
const spikeFiles = [`spikes/${modules}`, `${fixtureRoot}/spikes/${modules}`];
const transportFiles = sourceRoots.map((path) => `${path}/{data,platform}/${modules}`);
const layers = ['tokens', 'ui', 'data', 'platform', 'feature', 'app'];
const browserApis = ['fetch', 'localStorage', 'sessionStorage', 'indexedDB', 'caches'];

const local = (type, extra = {}) => ({ element: { type, ...extra }, module: { origin: 'local' } });
const external = (source) => ({ module: { origin: 'external', source } });
const react = external(['react', 'react/**']);
const radix = external(['@radix-ui/react-*', '@radix-ui/react-*/**', 'radix-ui', 'radix-ui/**']);

function architecture(path) {
  return {
    files: [`${path ? path + '/' : ''}src/${modules}`],
    plugins: { boundaries },
    settings: {
      'boundaries/root-path': resolve(root, path),
      'boundaries/legacy-templates': false,
      'boundaries/elements': [
        { type: 'feature', pattern: 'src/features/*', capture: ['area'] },
        ...layers.filter((layer) => layer !== 'feature')
          .map((layer) => ({ type: layer, pattern: `src/${layer}` })),
        { type: 'spike', pattern: 'spikes' },
      ],
      'import/resolver': {
        node: { extensions: ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json', '.css'] },
      },
    },
    rules: {
      'boundaries/no-unknown-files': 'error',
      'boundaries/dependencies': ['error', {
        default: 'disallow',
        checkAllOrigins: true,
        checkUnknownLocals: true,
        checkInternals: true,
        policies: [
          { from: local('ui'), allow: { to: [local(['ui', 'tokens']), react, radix] } },
          {
            from: local('ui', { fileInternalPath: 'AbstractText.tsx' }),
            allow: { to: external(['katex', 'katex/dist/katex.min.css']) },
          },
          { from: local('data'), allow: { to: local(['data', 'platform']) } },
          { from: local('platform'), allow: { to: local('platform') } },
          {
            from: local('platform', { fileInternalPath: 'sw.ts' }),
            allow: { to: external('workbox-precaching') },
          },
          {
            from: local('platform', { fileInternalPath: 'reader/**' }),
            allow: { to: [external('pdfjs-dist/**'), local('data', { fileInternalPath: 'reader-raster.ts' })] },
          },
          {
            from: local('feature'),
            allow: { to: [
              local(['ui', 'data', 'platform']),
              local('feature', { captured: { area: '{{ from.element.captured.area }}' } }),
              react,
            ] },
          },
          {
            from: local('app'),
            allow: { to: [
              local(layers), react, radix,
              external(['react-dom', 'react-dom/**', '@fontsource-variable/inter']),
            ] },
          },
          {
            from: local(['feature', 'app']),
            disallow: { to: local('ui', { fileInternalPath: '**/*.module.css' }) },
          },
        ],
      }],
    },
  };
}

const htmlSinks = ['innerHTML', 'outerHTML', 'dangerouslySetInnerHTML', 'insertAdjacentHTML', 'setHTMLUnsafe'];
const styleMember = 'MemberExpression:matches([property.name="style"], [property.value="style"])';
const styleRestriction = {
  selector: styleMember,
  message: 'Use styles from a UI component.',
};
const sourceRestrictions = [
  {
    selector: 'JSXAttribute[name.name="style"], Property:matches([key.name="style"], [key.value="style"]), CallExpression:matches([callee.property.name="setAttribute"], [callee.property.value="setAttribute"])[arguments.0.value="style"]',
    message: styleRestriction.message,
  },
  {
    selector: 'MemberExpression[object.type="MetaProperty"][object.meta.name="import"]:matches([property.name="glob"], [property.value="glob"])',
    message: 'Use explicit imports so ESLint can check layer boundaries.',
  },
  ...htmlSinks.map((name) => ({
    selector: [
      `JSXAttribute[name.name="${name}"]`,
      `MemberExpression[property.name="${name}"]`,
      `MemberExpression[property.value="${name}"]`,
      `Property[key.name="${name}"]`,
      `Property[key.value="${name}"]`,
    ].join(', '),
    message: 'Only the approved Markdown renderer may set HTML.',
  })),
];
const apiNames = `/^(${browserApis.join('|')})$/`;
const browserDestructuring = {
  selector: `:matches(VariableDeclarator[init.name=/^(window|self|globalThis)$/], AssignmentExpression[right.name=/^(window|self|globalThis)$/]) > ObjectPattern > Property:matches([key.name=${apiNames}], [key.value=${apiNames}])`,
  message: 'Use src/data or src/platform.',
};

export default defineConfig(
  globalIgnores(['.tmp/**', 'dist/**', 'src/tokens/build/**', `${fixtureRoot}/**`]),
  { linterOptions: { noInlineConfig: true } },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: root } },
    rules: { '@typescript-eslint/no-unsafe-type-assertion': 'error' },
  },
  {
    files: ['src/platform/sw.ts', 'vite.config.ts'],
    languageOptions: {
      parserOptions: { projectService: false, project: ['tsconfig.sw.json', 'tsconfig.vite.json'] },
    },
  },
  {
    files: ['**/*.{js,mjs,ts}'],
    languageOptions: { globals: globals.node },
  },
  {
    files: [...sourceFiles, ...spikeFiles],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: { 'no-restricted-syntax': ['error', styleRestriction, ...sourceRestrictions] },
  },
  {
    files: sourceRoots.map((path) => `${path}/**/*.{jsx,tsx}`),
    extends: [jsxA11y.flatConfigs.recommended],
  },
  {
    files: ['tests/stories/**/*.stories.tsx'],
    extends: [testingLibrary.configs['flat/react']],
  },
  {
    files: [...sourceFiles, ...spikeFiles],
    ignores: transportFiles,
    rules: {
      'no-restricted-syntax': ['error', styleRestriction, ...sourceRestrictions, browserDestructuring],
      'no-restricted-globals': ['error', {
        globals: browserApis.map((name) => ({ name, message: 'Use src/data or src/platform.' })),
        checkGlobalObject: true,
      }],
    },
  },
  {
    files: sourceRoots.map((path) => `${path}/platform/reader/${modules}`),
    rules: {
      'no-restricted-syntax': ['error', ...sourceRestrictions, {
        selector: `${styleMember}:not(`
          + 'MemberExpression[property.name=/^(overflow|position|transformOrigin|inset|width|height|pointerEvents|display|transform)$/] > .object, '
          + 'CallExpression[arguments.0.value=/^--(total-scale-factor|scale-round-[xy])$/] > MemberExpression.callee[property.name="setProperty"] > .object)',
        message: 'Inline reader styles may set only PDF geometry and overlay positioning.',
      }],
    },
  },
  architecture(''),
  architecture(fixtureRoot),
);
