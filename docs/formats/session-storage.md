# Session storage

## What it is

Per-tab signals that can survive a reload.

## Who writes it

The page during owner sign-in, sign-out, authorization loss and upload.

## Schema version

No version field. The upload journal key has a v1 suffix.

## Fields

| Key | Stored value |
| --- | --- |
| `owner_toast` | String `in`, `out` or `lost`. |
| `scholar_upload_pending_v1` | JSON `{target, id}` with nullable upload id. |

## Merge rule

Each write replaces the tab's value. The toast reader removes its key after reading. Recovery clears a journal for this target and opens a recorded live upload or reports that the upload did not finish.

## Classic source

`index.html:16070-16076`, `16115-16153` (owner toast), `18681-18690` (upload journal).

## Sample

Upload journal value.

```json
{"target":"example-target","id":null}
```
