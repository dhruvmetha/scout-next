# Daily decisions

## What it is

- `daily_handled.json`

The owner ledger that records which Daily picks were handled and which actions were undone.

## Who writes it

The owner page. The worker uses it as input when it makes picks.

## Schema version

`schema: 1`. A missing file means empty operations and retractions. Limit 4 MiB. The strict JSON reader uses the same rules as [Daily picks](daily-current.md).

## Fields

`operations` maps UUIDs to `{paper, pool, kind, at, predecessor, card, delta}`, with optional `predecessors`. `kind` is `pass`, `save` or `read`. `predecessor` is a UUID or null. `predecessors`, when present, is a sorted unique array including any non-null predecessor. `card` holds `day`, `interest`, `slot` and zero-based `position` (0 to 9). The `delta` contains `fields`, a map of `is_read` and `is_passed` edits with string `before` and `after`, and `lists`, an array of `{id, name, before, after, added_at}` with boolean membership and a UTC timestamp or null. `undone` is the sorted union of retracted operation UUIDs. Timestamps use UTC seconds.

## Merge rule

Union operations and retractions. The same id with different canonical content is a conflict. Undo retracts one operation and changes only values still owned by that operation, preserving other operations and unrelated owner changes. Reread paper state, definitions and ledger at one head and publish the canonical ledger and the layout's paper file together without force. On a conflict retry up to three attempts. On a failed response other than a conflict, both files must read back byte-identical before the page acknowledges the save.

## Classic source

`index.html:4620`, `4793`, `10547-10612` (read and validate), `10853-10929` (union, Undo and backup), `10986-11042` (paired commit).

## Sample

```json
{"operations":{},"schema":1,"undone":[]}
```
