# Local upload state

## What it is

`scholar_upload_state` keeps the protected [upload state](upload-state.md) files. Older clients can change their local row copies without replacing this record.

## Who writes it

The unlocked owner page, including reconciled remote reads and push acknowledgements.

## Schema version

IndexedDB version 1, object store `files`. The value uses a [vault envelope](vault.md) v1.

## Fields

Key `upload-state-<upload-id>.json` points to `{env, sha, base, dirty}`. `sha` is the Git blob SHA or null, `base` is the last remote envelope timestamp or null, and `dirty` records pending publication.

## Merge rule

Keep a dirty copy or the latest verified clean one. A clean replacement checks that the captured local record still matches. For writes, decrypt and join features and removals, then replace only if the stored ciphertext is still the one used in the merge. Retry on a concurrent edit. Publishing uses the r49 notes push and keeps later edits dirty even after an older push succeeds.

## Classic source

`index.html:17609`, `17676-17760` (store, read and write), `20345-20363`, `20387-20406` (merge and acknowledgement).

## Sample

Record wrapper with a dummy envelope.

```json
{"env":{"v":1,"iv":"AAAAAAAAAAAAAAAA","ct":"AAAAAAAAAAAAAAAAAAAAAA==","updated":"2001-02-03T00:00:00Z"},"sha":null,"base":null,"dirty":true}
```
