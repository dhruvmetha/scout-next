# Scout code rules

Approved by Dhruv on 9 December 2026, with the calls in `DESIGN.md` section 6: "Okay go for it".

Every rule names its source and its check. A check is a lint rule, a named test or review. When a rule has no automatic check, review enforces it and says so.

## 1. Playbooks

The app follows these public playbooks by name (design document, section 5.3).

| Playbook | What it says | Check |
|---|---|---|
| [Rules of React](https://react.dev/reference/rules) | Components and hooks are pure; props and state are never mutated; side effects stay out of render; hooks follow their call rules | `eslint-plugin-react-hooks` (recommended, including its purity rules); `<StrictMode>` in `src/app/main.tsx` |
| [Bulletproof React](https://github.com/alan2207/bulletproof-react) | Code is organised by feature; imports flow one way, shared code then features then the app; features do not import each other | ESLint import restrictions (section 2) |
| [Component Driven](https://www.componentdriven.org/) with [Storybook's Component Story Format](https://storybook.js.org/docs/api/csf) | Components are built on their own, smallest first, then composed into screens | a story for every component state; the phase order |
| [typescript-eslint strict type-checked](https://typescript-eslint.io/users/configs/#strict-type-checked) | No `any`, no floating promises, no unsafe casts | `typescript-eslint` `strictTypeChecked` |
| [WAI-ARIA Authoring Practices](https://www.w3.org/WAI/ARIA/apg/) and [WCAG 2.2](https://www.w3.org/TR/WCAG22/) | How menus, dialogs, tabs and sheets behave for keyboard and screen readers; contrast and target sizes | Radix primitives; `eslint-plugin-jsx-a11y`; axe on every story; the contrast test |
| [Testing Library's guiding principle](https://testing-library.com/docs/guiding-principles) | Tests use the app the way a person does, by role and visible text | Testing Library queries; Playwright role locators |

No playbook covers the PDF and Pencil reader, encrypted sync through GitHub or Daily's decision ledger. Their rules come from the design document and the parity ledger.

## 2. Folders and imports

| Folder | Holds | May import |
|---|---|---|
| `src/tokens` | DTCG JSON; the only place a raw design value appears | nothing |
| `src/ui` | the design system: components and their CSS Modules | `src/tokens`, React, Radix |
| `src/features/<area>` | one folder per area: feed, following, lists, search, paper, daily, interests, people, settings, reader, chat, notes, uploads, media | `src/ui`, `src/data`, `src/platform`, React |
| `src/data` | GitHub transport, formats, merges, ranking, filters, encryption, commands | `src/platform`; never React |
| `src/platform` | IndexedDB adapters, the service worker, the PDF engine, device checks | the browser only |
| `src/app` | the shell, routes and providers | everything above |

Rules, each enforced by ESLint and proven by a fixture in `tests/rules/`:
1. Imports flow one way: `tokens`, then `ui`, `data` and `platform`, then `features`, then `app`.
2. No feature imports another feature. Shared code moves down into `ui` or `data`.
3. `src/data` never imports React.
4. `src/ui` never imports `src/data` or `src/features`.
5. Only `src/data` and `src/platform` touch `fetch`, `localStorage`, `sessionStorage`, `indexedDB` or `caches`.
6. Nothing in `src/` imports `spikes/`.

## 3. TypeScript

- `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` and `noImplicitOverride` are on. Check: `tsconfig.json`; `npm run typecheck` in CI.
- No `any`, no non-null assertions, no unchecked casts, no floating promises. Check: `strictTypeChecked`.
- Bytes from outside (GitHub, IndexedDB, localStorage, the Claude API, the bridge, a PDF) are checked at run time before the app uses them, by one validator per format. Check: a test per validator with a bad sample; review.

## 4. React

- Components are pure. Rendering never starts a write, a request or a paid call. Check: react-hooks lint; review.
- No effect that only derives state from props or other state. Check: review.
- A user action calls a command from `src/data`. The command captures the paper, the target and the baseline when the action happens, not when it finishes. Check: command tests.
- Lists use stable keys from data ids, never the array index. Check: review.

## 5. Styling

- CSS Modules only, and only in `src/ui`. Check: `scripts/check-css-location.mjs`.
- Values only through role tokens (`DESIGN.md`, section 3). No raw colour, size, spacing, radius, shadow or duration, and no `var()` fallback with a raw value. Check: Stylelint.
- No `!important`. Check: Stylelint.
- No inline `style`, except the allowed list in `DESIGN.md`, and only in `src/platform/reader` and the user-scale code. Check: ESLint.
- Layout inside screens uses the layout components (Stack, Cluster, Grid, Split), whose spacing props take token names only. Check: their prop types.
- Variants are typed. A Button or Menu can be only what its type allows. Check: TypeScript.

## 6. Writes to GitHub

Every multi-file write follows one pattern (design document, section 8.3):
1. Capture the branch head H.
2. Read every input at H.
3. Merge.
4. Build the tree on H's tree and commit with parent H.
5. Move the branch with `force: false`.

A conflict means read and merge again. A lost response means checking that operation's own acknowledgement before any retry. Every file keeps classic's merge rule, written in `docs/formats/`.

Undo is an operation, not a saved copy of the screen. It re-reads, checks that the action still owns its change, and applies the smallest inverse.

Check: the fake Git history test, which injects a competing commit before and after each read.

## 7. Security

- One Markdown renderer, sanitized with DOMPurify, is the only code that sets HTML. Check: ESLint bans `dangerouslySetInnerHTML`, `innerHTML` and `outerHTML` elsewhere; rules fixture.
- A Content Security Policy limits scripts to the app's own files and connections to GitHub, the Claude API, the bridge, and the paper and media hosts the app already uses. Check: a build test reads the policy.
- No telemetry that could collect titles, prompts, notes or keys. Check: the policy's connection list; review.
- Libraries come from npm, pinned in `package-lock.json`, bundled. No runtime CDN. Check: the policy; `npm ci` in CI.

## 8. Storage isolation

Until switch day the preview shares an origin with classic (design document, section 8.2).
- Every preview cache, database, key, lock and channel starts with `sx-preview-`. Check: storage-identity tests on both builds.
- The preview never opens a classic database, never writes a classic key, and never borrows classic's token, API key, remembered notes key or pending edits. Check: the same tests, on a filled classic profile.
- The preview never writes the real library. It runs on made-up fixtures; looking at the real library uses a read-only token, with every write blocked below the UI. Check: inspection-mode tests.

## 9. Tests

- Unit and component tests use Vitest and Testing Library, querying by role and visible text. Check: `testing-library` ESLint plugin from the first component window.
- Browser tests use Playwright on Chromium and WebKit, with role locators. Check: review.
- Every component state has a Storybook story with an axe check and an approved screenshot. Check: Storybook test runner in CI.
- Fixtures are made up. No real paper id, title, note, token or key is ever committed. Check: review.
- Claude API and bridge streams are replayed from recorded fixtures, never called live. Check: the network layer refuses those hosts in tests.
- A failing test comes first. A bug fix lands with the test that failed before it. Check: review.

## 10. Done means

A change is done when:
1. CI is green: tokens, typecheck, ESLint, Stylelint, unit tests, contrast, build, and from window 2 Storybook and Playwright.
2. Every new component state has a story Dhruv has approved, and every new screen matches a mockup he picked.
3. Its parity ledger rows (`docs/parity/ledger.csv`) point to the tests that prove them.
4. The code it replaces is deleted in the same change, tests migrated.
5. Review found no second component for an existing job.
