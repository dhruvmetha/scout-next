# Paper notes

## What it is

- `annotations/<paper-id>.json`

One paper's encrypted notes, PDF annotations and ink. Upload paper notes also carry copies of some upload features.

## Who writes it

The owner page. The worker leaves annotation files alone.

## Schema version

[Vault envelope](vault.md) v1 and record `v: 1`. A legacy single `notes` string and `notesUpdated` become an entry when there are no entries yet.

## Fields

- `id` matches the file stem. `entries` holds `{id, text, created, updated}` and optional `hand`.
- `annos` holds `{id, kind, page, quote, rects}` and optional `note`, `prefix`, `suffix`, `color`, `created`, `updated` and `hand`. Page numbers are one-based. Rectangles are `[x, y, width, height]` in page fractions. A handwriting-only comment with empty typed text uses a word joiner (`U+2060`) in `note` on disk and decodes it back to empty.
- `ink` holds `{id, page, color, w, pts, created, updated}`. Color is hex and width and coordinate pairs are in page fractions. `hand` is `{h, strokes, px?}`, with height relative to card width and optional integer pixel size. Card strokes use the same id, color, width, points and optional timestamps, with coordinates relative to card width.
- `deleted` maps item ids to deletion timestamps. `pdf` is null or has optional `fp` and `url`. Upload copies `uploadReview`, `uploadBrief` and `uploadSimilar` have their own clocks in [upload state](upload-state.md).

## Merge rule

Normalize legacy text first. Union items by id, take the greater `updated` time with the first input winning ties, and suppress an item when its tombstone is at least as new. The second tombstone map overwrites matching keys from the first. Sort note entries by `created`. Use the second PDF descriptor if it is truthy. Upload feature clocks govern their copies, and upload removals strip those copies. Recompute paper counts in the [notes index](notes-index.md) after a merge. The same pinned-head retry applies.

## Classic source

`index.html:17257-17268`, `20111-20186` (checks), `20271-20287` (merge), `20339-20417` (push), `20708-20722` (legacy normalization), `20888-20894` (write).

## Sample

Decrypted record.

```json
{"v":1,"id":"example-paper-amber","entries":[{"id":"nexample","text":"Test this fold with thicker paper.","created":"2001-02-03T00:00:00Z","updated":"2001-02-03T00:00:00Z"}],"annos":[],"ink":[],"deleted":{},"pdf":null}
```
