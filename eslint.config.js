import { resolve } from 'node:path';
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import boundaries from 'eslint-plugin-boundaries';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const root = import.meta.dirname;
const fixtureRoot = 'tests/rules/fixtures';
const sourceRoots = ['src', `${fixtureRoot}/src`];
const sourceFiles = sourceRoots.map((path) => `${path}/**/*.{js,jsx,ts,tsx}`);
const transportFiles = sourceRoots.map((path) => `${path}/{data,platform}/**/*.{js,jsx,ts,tsx}`);
const layers = ['tokens', 'ui', 'data', 'platform', 'feature', 'app'];
const browserApis = ['fetch', 'localStorage', 'sessionStorage', 'indexedDB', 'caches'];

const local = (type, extra = {}) => ({ element: { type, ...extra }, module: { origin: 'local' } });
const external = (source) => ({ module: { origin: 'external', source } });
const react = external(['react', 'react/**']);
const radix = external(['@radix-ui/react-*', '@radix-ui/react-*/**', 'radix-ui', 'radix-ui/**']);

function architecture(path) {
  return {
    files: [`${path ? path + '/' : ''}src/**/*.{js,jsx,ts,tsx}`],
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
        node: { extensions: ['.js', '.jsx', '.mjs', '.ts', '.tsx', '.json', '.css'] },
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
          { from: local('data'), allow: { to: local(['data', 'platform']) } },
          { from: local('platform'), allow: { to: local('platform') } },
          {
            from: local('platform', { fileInternalPath: 'reader/**' }),
            allow: { to: external('pdfjs-dist/**') },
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
const styleRestriction = {
  selector: 'JSXAttribute[name.name="style"], MemberExpression[property.name="style"], MemberExpression[property.value="style"], CallExpression[callee.property.name="setAttribute"][arguments.0.value="style"]',
  message: 'Use styles from a UI component.',
};
const htmlRestrictions = [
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

export default defineConfig(
  globalIgnores(['dist/**', 'src/tokens/build/**', `${fixtureRoot}/**`]),
  { linterOptions: { noInlineConfig: true } },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: root } },
    rules: { '@typescript-eslint/no-unsafe-type-assertion': 'error' },
  },
  {
    files: ['**/*.{js,mjs,ts}'],
    languageOptions: { globals: globals.node },
  },
  {
    files: sourceFiles,
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: { 'no-restricted-syntax': ['error', styleRestriction, ...htmlRestrictions] },
  },
  {
    files: sourceRoots.map((path) => `${path}/platform/reader/**/*.{js,jsx,ts,tsx}`),
    rules: { 'no-restricted-syntax': ['error', ...htmlRestrictions] },
  },
  {
    files: sourceRoots.map((path) => `${path}/**/*.{jsx,tsx}`),
    extends: [jsxA11y.flatConfigs.recommended],
  },
  {
    files: sourceFiles,
    ignores: transportFiles,
    rules: {
      'no-restricted-globals': ['error', {
        globals: browserApis.map((name) => ({ name, message: 'Use src/data or src/platform.' })),
        checkGlobalObject: true,
      }],
    },
  },
  architecture(''),
  architecture(fixtureRoot),
);
