# Scout Next

Scout Next is the rebuild of Scout as a static React app. The first version shows an empty page with the shared theme and bundled Inter font.

## Run locally

Use Node 24 and npm 11 or later. Run `npm ci`, then `npm run tokens` and `npx vite`.

| Command | What it does |
| --- | --- |
| `npm run tokens` | Builds the CSS variables and TypeScript role names. |
| `npm run typecheck` | Checks TypeScript. |
| `npm run lint` | Checks TypeScript, JavaScript and import boundaries. |
| `npm run lint:css` | Checks where CSS files live and what values they use. |
| `npm test` | Runs the lint, token and build policy tests. |
| `npm run build` | Builds the static app in `dist/` for `/scout-next/`. |

Run the token build before the other checks. See [Design rules](DESIGN.md) for token values and [Code rules](ENGINEERING.md) for folder, style and security rules.
