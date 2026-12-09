# Copy preferences and receipts

## What it is

`scholar_mycopy` keeps on-device export preferences and receipts for plain or annotated PDFs.

## Who writes it

The owner page. The Mac helper owns the selected folder and its delivered files.

## Schema version

IndexedDB version 1, object stores `prefs` and `receipts`.

## Fields

- `prefs` uses the target as key. Its value has booleans `plain`, `annotated`, `notesDone`, `folderDone` and `later`. `plain` and `annotated` default to true. Optional `pending` has `ids`, `kinds` and `cursor` for a mobile share batch.
- `receipts` keys are `<target>:<id>:<kind>`. Values have `id`, `kind` (`plain` or `annotated`), `filename`, `sourceHash`, `revision`, `outputHash` and `generation`. Mobile uses generation zero. Preparing a mobile export records its generated metadata before handoff, so this alone does not prove a file was saved.

## Merge rule

Replace preferences for the target. A verified Mac commit replaces the matching receipt, and the helper's current receipt list replaces the in-memory view at refresh. Mobile reads its local receipts. Copies are derived from the original and current notes, with no editable state merged back from exported bytes. The database holds no rendered PDF.

## Classic source

`index.html:27054-27067` (stores and prefs), `27155-27162` (helper refresh), `27217-27223`, `27245` (receipts), `27265-27266` (erase).

## Sample

```json
{"plain":true,"annotated":true,"notesDone":true,"folderDone":false,"later":false}
```
