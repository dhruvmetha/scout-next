# Offline app caches

## What it is

Cache API stores for the classic app shell and its pinned browser libraries.

## Who writes it

The service worker registered by the page under `APP_ROOT`, with `updateViaCache: "none"`.

## Schema version

The r49 `sw.js` has `VERSION = 5`, giving `scout-shell-v5` and `scout-libs-v5`.

## Fields

Entries pair GET request URLs with cloned HTTP responses. The shell uses the canonical app root for its HTML key and app-root URLs for its allowlisted bootstrap files. The library cache uses the full URL of a reviewed CDN resource, including fonts and PDF tooling. Private requests and PDF originals bypass both caches.

## Merge rule

For the shell, try network first and use the cached answer after failure or a four-second wait. A new same-origin 200 response replaces its entry. A navigation response must also be HTML. For libraries, use the cached response first and fetch on a miss. CORS requests bypass opaque hits. At install, warm allowlisted resources and carry forward eligible library entries. At activation, delete every other cache with a `scout-` prefix. The preview uses `sx-preview-`.

## Classic source

`index.html:5318` (registration), `sw.js:22-55` (version, install and deletion), `sw.js:60-136` (routing, warming and writes).

## Sample

A request to `https://example.invalid/scout/` maps to its 200 HTML response in `scout-shell-v5`.
