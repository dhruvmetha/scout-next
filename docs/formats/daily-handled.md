# Daily decisions

## What it is

- `daily_handled.json`

The owner ledger that records which Daily picks were handled and which actions were undone.

## Who writes it

The owner page. The worker uses it as input when it makes picks.

## Schema version

`schema: 1`. A missing file means empty operations and retractions. Limit 4 MiB. The strict JSON reader uses the same rules as [Daily picks](daily-current.md).

## Fields

`operations` maps UUIDs to `{paper, pool, kind, at, predecessor, card, delta}`, with optional `predecessors`. Paper ids match `^[a-z0-9][a-z0-9-]{0,199}$` and cannot start with `up-`. `kind` is `pass`, `save` or `read`. `predecessor` is a UUID or null. `predecessors`, when present, is a sorted unique array including any non-null predecessor. `card` holds `day`, `interest`, `slot` and zero-based `position` (0 to 9). `interest` is 1 to 400 Unicode code points with no C0 controls.

The `delta` contains `fields`, a map of `is_read` and `is_passed` edits with `before` and `after` limited to the strings `''`, `'false'` and `'true'`, and `lists`, an array of `{id, name, before, after, added_at}` with boolean membership and a UTC timestamp or null. List `id` and `name` are at most 200 Unicode code points each. Write the list definition id when available, otherwise use `to-read` for `To read` or `legacy:<name>`. `undone` is the sorted union of retracted operation UUIDs. Timestamps use UTC seconds.

## Merge rule

Union operations and retractions. The same id with different canonical content is a conflict. Undo retracts one operation and changes only values still owned by that operation, preserving other operations and unrelated owner changes. Undo resolves the list name by id and uses the stored name through the definitions when the id is unknown. Reread paper state, definitions and ledger at one head and publish the canonical ledger with no trailing newline and the layout's paper file together without force. On a conflict retry up to three attempts. On a failed response other than a conflict, both files must read back byte-identical before the page acknowledges the save.

## Classic source

`index.html:4620`, `4793`, `10553-10556` (`dailyCanonical`), `10558-10612` (read and `dailyCheck` at `10566-10603`), `10853-10929` (union, Undo and backup, including `dailyListName` at `10877-10882`), `10988-11042` (`saveDailyBundle`, ledger bytes at `11010`), `11081-11087` (`dailyListDelta`).

## Sample

```json
{"operations":{},"schema":1,"undone":[]}
```
