# Classic baseline and parity

The baseline is the classic Scout r49 release. [Classic baseline](classic-baseline.json) records the Pages commit from r49-pushed.json, the SHA-256 of `index.html` checked against r49-manifest.json, and SHA-256 hashes of the classic checkout's page tests and harness files.

[Classic tests](classic-tests.csv) gives each inventoried file one primary area. The inventory includes files under classic `tests/` that reference the classic `index.html` directly or through a required harness, excluding `tests/fixtures/`. It includes suite runners that reach the page through their child suites. Kind describes Chrome, a JavaScript VM, Python, or other files such as static checks and runners that use several kinds. Dispositions start at `todo`.

[Routes](routes.csv) records the hash forms and fallbacks in `applyHash` and `retiredHash` as r49 ships them. The weekly note and To review open through the menu on Interests and Lists respectively.
Scout uses native browser history under the routing exception at design spec line 532 because React Router's hash mode needs a history adapter to emit Scout's `#all` spelling.

[Ledger](ledger.csv) follows the 11 areas in design spec section 7 and the ownership windows in section 11. Source references give a function and a one-based line in r49 `index.html`. Test paths are relative to the classic checkout and separated by semicolons. Some rows cite worker tests for the other end of a page operation. An empty classic test field marks a coverage gap. Every row starts `open` with an empty `new_test` field.

For areas that span windows, the vault codec and notes race belong to windows 2-3, the shared paper view to 4-5, reader and PDF retention work to 8-9, Ten questions and Settings and copies to 10-11, and the site update and offline lifecycle to 12-13. Classic chat uses Golos Text. The rebuild uses Inter throughout as the plan requires.

Run `npx vitest run tests/parity` from Scout Next to check the ledger and inventories without the classic checkout.

## Reader spike

The [iPad check](https://dhruvmetha.github.io/scout-next/spikes/reader/?pdf=https://arxiv.org/pdf/2410.24164) is pending. On iPad, highlight a phrase, write over a word with Pencil, scroll with a finger, and zoom from 100% to 300% and back. Check that the marks stay on the words and that a finger never draws.
