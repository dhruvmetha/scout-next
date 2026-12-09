# Notes index

## What it is

- `annotations/_index.json`

Encrypted note counts, highlight labels and shared reading and upload metadata.

## Who writes it

The owner page, after working in the vault. The worker leaves it alone.

## Schema version

[Vault envelope](vault.md) v1 containing an object with `v: 1`. The encrypted file has a 4 MiB cap.

## Fields

- `papers` maps paper ids to `{h, c, g, d, updated}`. The optional nonnegative counts are highlights, comments, note entries and ink strokes. A zero-count entry is valid.
- `colors` maps color names to strings. `colorsUpdated` timestamps the whole map.
- `reading` maps paper ids to `{pos, pages, at, dev, done}`. `lists` maps list names to the same timed metadata as `scholar_list_meta_v1` in [localStorage](local-storage.md), including membership dates and dismissed suggestions.
- `uploads` holds the upload row map, including removals. `reviewFolders` holds the folder definitions. Those copies reconcile with [upload state](upload-state.md) and [review folders](review-folders.md). CLAUDE.md's short index description lists note presence and color names. Classic persists these other maps as well.

## Merge rule

Merge paper entries by `updated`, with the first entry winning ties. Keep zero entries to prevent resurrecting cleared counts. Take the newer whole color map, first on ties. Merge reading and list times by their own clocks. List maps use own properties, including names like `__proto__`, and preserve the multi-interest choice only while its first entry matches the legacy value. Merge upload rows and folders by their own rules. The r49 save pins all notes reads to its commit parent and allows up to four attempts on conflict. If the save fails, it leaves edits pending for a retry in 30 seconds.

## Classic source

`index.html:4616-4626` (`privatePathCap`), `6333`, `20142-20166` (fields), `20237-20261` (local write), `20288-20303` (merge), `20330-20417` (`pushNotes`, conflict retry at `20388`), `20628-20630`, `20778-20789` (counts).

## Sample

Decrypted record.

```json
{"v":1,"papers":{},"colors":{"orange":"Check later"},"colorsUpdated":"2001-02-03T00:00:00Z"}
```
