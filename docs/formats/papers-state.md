# Paper state

## What it is

- `papers_state.csv`

Sparse owner state keyed by paper id. The page keeps orphan rows for papers no longer in the metadata file.

## Who writes it

The owner page writes live state. The library migration and rollback maintain the paired layouts.

## Schema version

Layout 5 uses `id` as the first column. A rollback archive uses `orphan_id` with the same trailing columns and can accompany layouts 1 to 4 only. Limit 4 MiB.

## Fields

The required header after the id is `is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed`. Flags are strings. Empty cells mean default, with `false` also a default for `is_read` and `is_starred`. `user_lists`, `theme_groups` and `topics_removed` hold pipe-separated names. `match_strengths` holds pipe-separated `name=value` entries. `pdf_url` holds an override and `pdf_removed` suppresses the machine URL. `user_notes` is a legacy owner cell. The encrypted reader notes use their own files.

Read an optional UTF-8 BOM, LF or CRLF and standard doubled quotes. Refuse NUL, malformed quoting, wrong widths, duplicate ids and ids with surrounding whitespace. Write rows sorted by id using UTF-16 code-unit order, omit default-only rows, write default cells empty and end every row with CRLF. Quote a cell containing `"`, a comma, CR, LF or `U+FEFF`, or starting or ending with a space. Double any quotes within the cell.

## Merge rule

Start with remote rows, including orphans. A field unchanged from the loaded row keeps the remote value. Apply local additions and removals to list/topic sets and apply per-interest strength changes under current aliases. On other changed fields, take the local value. Keep pending edits to missing papers as orphan state in layout 5. Acknowledge only the edits included in the save. When Daily has pending decisions, commit this file and its ledger together.

After merging paper fields on save, apply loaded list definitions to `user_lists` if any definitions exist. Map old names to the current live name and drop names that belong only to deleted lists.

## Classic source

`index.html:4211` (`STATE_CAP`), `4793`, `5796-5960` (schema, `parseStateText` at `5869-5885`, `stateCell` at `5886` and `serializeState` at `5888-5895`), `5975-6016` (save and acknowledgement), `6188-6194` (`listDefName` and `listDefLists`), `6305-6314` (`listDefsFields`), `10986-11042` (Daily), `16327-16385` (field deltas).

## Sample

```csv
id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed
example-paper-amber,true,,,,,,,,,,,
```
