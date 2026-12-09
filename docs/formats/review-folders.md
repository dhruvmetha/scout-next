# Review folders

## What it is

- `annotations/up-review-folders-v1.json`

Encrypted definitions for upload review folders. The folder assignments live in upload state.

## Who writes it

The owner page. The encrypted index and localStorage hold copies.

## Schema version

[Vault envelope](vault.md) v1 around a v1 [paper notes record](paper-notes.md) with the fixed id `up-review-folders-v1`.

## Fields

The record's `reviewFolders` maps `folder-` ids to `{name, names, history, created, at, order, deleted}`. `names` is the set of all names used and `history` holds `{name, at}` entries. `order` is numeric. The surrounding note fields are initialized to their empty defaults.

## Merge rule

A tombstone beats a live row. Otherwise take the later `at` and then the greater name on a tie. Keep the earliest creation time and smallest order across copies. Union and sort names, merge history by the time/name pair, and sort history and ids for stable output. Repair the copies from the merged definitions.

## Classic source

`index.html:17223-17273` (record and merge), `17334-17344` (copies), `20154-20159` (validation), `20245-20261`, `20281-20284` (write and field merge).

## Sample

Decrypted record.

```json
{"v":1,"id":"up-review-folders-v1","entries":[],"annos":[],"deleted":{},"pdf":null,"reviewFolders":{"folder-example":{"name":"Check folds","names":["Check folds"],"history":[],"created":"2001-02-03T00:00:00Z","at":"2001-02-03T00:00:00Z","order":1,"deleted":false}}}
```
