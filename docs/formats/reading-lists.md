# Reading lists

## What it is

- `reading_lists.json`

List definitions by stable id. Published paper membership lives in `user_lists` in [paper state](papers-state.md) or the legacy papers table. Upload membership lives in [upload state](upload-state.md).

## Who writes it

The owner page. It can save definitions while notes are locked. The worker leaves this file alone.

## Schema version

`schema: 1`. A missing file means no definitions. Limit 512 KiB.

## Fields

`lists` maps ids to `{name, names, created, at, interest, deleted}` with optional `interests` and `restores`. New ids are `list-` plus a UUID. `names` must include `name` and can include its history. Each name must be nonempty with no surrounding whitespace or `|`, and cannot be a machine lane (`Starting set`, `Near misses` or `Random picks`). `created` and `at` are strings that must parse with `Date.parse`. `interest` is the first choice or null. `interests` keeps the full set while its first choice agrees with `interest`, otherwise it falls back to the single legacy choice. `restores` links a new definition to its deleted ancestor. Ids and any `restores` value must be nonempty strings of at most 1,000 UTF-16 code units.

A bad row rejects the whole file. Write `JSON.stringify({schema: 1, lists}) + '\n'`.

## Merge rule

Merge by id, union name history, keep the later `at` and apply only locally changed name, deletion or interest fields. A remote tombstone wins, and earlier names remain reserved to their list family. Two devices migrating the same legacy list can share one definition when its name and creation time agree. Rename Undo can return to an old name. Delete Undo creates a new linked definition. Save through the owner Contents retry path before a Daily commit refers to list ids.

## Classic source

`index.html:6138-6193` (fields and lookup, including `listDefsParse` at `6165-6181`), `6201-6210` (`listDefsChange`), `6226-6257` (`mergeListDefs` and serialization), `6259-6273` (load), `8281-8284` (machine lanes), `10229` (`isProjectName`), `10986-11009`, `16488` (write).

## Sample

```json
{"schema":1,"lists":{"list-01234567-89ab-4def-8123-456789abcdef":{"name":"Paper models","names":["Paper models"],"created":"2001-02-03T00:00:00Z","at":"2001-02-03T00:00:00Z","interest":null,"deleted":false}}}
```
