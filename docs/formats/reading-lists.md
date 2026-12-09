# Reading lists

## What it is

- `reading_lists.json`

List definitions by stable id. Published paper membership lives in `user_lists` in [paper state](papers-state.md) or the legacy papers table. Upload membership lives in [upload state](upload-state.md).

## Who writes it

The owner page. It can save definitions while notes are locked. The worker leaves this file alone.

## Schema version

`schema: 1`. A missing file means no definitions. Limit 512 KiB.

## Fields

`lists` maps ids to `{name, names, created, at, interest, deleted}` with optional `interests` and `restores`. `names` includes the current name and its history. `created` and `at` are date strings. `interest` is the first choice or null. `interests` keeps the full set while its first choice agrees with `interest`, otherwise it falls back to the single legacy choice. `restores` links a new definition to its deleted ancestor.

## Merge rule

Merge by id, union name history, keep the later `at` and apply only locally changed name, deletion or interest fields. A remote tombstone wins, and earlier names remain reserved to their list family. Two devices migrating the same legacy list can share one definition when its name and creation time agree. Rename Undo can return to an old name. Delete Undo creates a new linked definition. Save through the owner Contents retry path before a Daily commit refers to list ids.

## Classic source

`index.html:6138-6193` (fields and lookup), `6226-6273` (merge), `10986-11009`, `16488` (write).

## Sample

```json
{"schema":1,"lists":{"example-list":{"name":"Paper models","names":["Paper models"],"created":"2001-02-03T00:00:00Z","at":"2001-02-03T00:00:00Z","interest":null,"deleted":false}}}
```
