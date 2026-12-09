# Weekly activity

## What it is

- `activity.json`

The worker's weekly note and author suggestions.

## Who writes it

The worker. The page reads it when the owner opens Interests or People and rejects writes.

## Schema version

`scout-activity-v1` or `scout-activity-v2` in `format`. Version 2 adds `people` and a `follow` source. Limit 64 KiB UTF-8 without a BOM.

## Fields

- `generated_at` is UTC to the second. `window_days` is 7. `added` has `total` and `by_source` with `quickread`, `harvest`, `survey`, `manual`, `unknown` and in v2 `follow`. `turned_away` has `total`, `no_match` and `touches_only`. Counts are nonnegative safe integers and must add up.
- `examples` has arrays `added` (`{id, title, why}`) and `turned_away` (`{title, why}`). Each has at most five entries and at most its count. Added ids are unique library paper ids.
- `suggested` holds up to ten `{name, level, date}` entries from the covered week with `level` `probably` or `definitely`. `problems` has `failed_passes` and `waiting` counts.
- In v2, `people.suggested` has `{key, name, openalex, reason, papers}` and `people.checks` has `{key, name, why}`. Up to 20 of each, with unique keys within each array. `openalex` can be empty.

## Merge rule

Adopt one valid worker snapshot. The reader checks exact keys, counts, dates, array bounds and text limits. A missing or invalid document clears the note for that read.

## Classic source

`index.html:4630`, `14634-14738` (format and read), `16186` (write guard).

## Sample

```json
{"format":"scout-activity-v2","generated_at":"2001-02-03T00:00:00Z","window_days":7,"added":{"total":0,"by_source":{"quickread":0,"harvest":0,"follow":0,"survey":0,"manual":0,"unknown":0}},"turned_away":{"total":0,"no_match":0,"touches_only":0},"examples":{"added":[],"turned_away":[]},"suggested":[],"problems":{"failed_passes":0,"waiting":0},"people":{"suggested":[],"checks":[]}}
```
