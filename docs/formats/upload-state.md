# Upload state

## What it is

- `annotations/upload-state-<upload-id>.json`

The authoritative encrypted features of an upload. An upload id is `up-` and 12 lowercase hex digits.

## Who writes it

The unlocked owner page, through its [upload state database](scholar_upload_state.md). The local upload row and older note fields hold copies of supported features.

## Schema version

[Vault envelope](vault.md) v1 with a v1 inner record.

## Fields

`{v, id, upload, state}`, where `id` is the filename stem and `upload` is the upload id. A removal record carries `removed` as an ISO time and drops `state`. Live `state` keys are:

| Feature | Value |
| --- | --- |
| `review` | `folderId`, `done`, `toRead` and `read`, each paired with its own clock `folderAt`, `doneAt`, `toReadAt` and `readAt`. |
| `brief` | `{v, at, headline, summary, authors, abstract, title}`, the upload summary. Limits in UTF-16 code units are `headline` 300, `summary` 4,000, `authors` 2,000, `abstract` 16,000 and `title` 500. |
| `similar` | `{v, state, at, attempts}`, with `request_id`, epoch-millisecond `retry_at` and `key_reloaded` for an in-flight lookup or retry, or `papers` when done. Each result has `paper_id` (positive safe integer), `title`, `venue`, `year`, `url`, `closeness` (`Very close`, `Close` or `Related`), `in_library` and `library_row_id`. |
| `lists` | List name to `{on, at, listId?}`. A list name is at most 200 UTF-16 code units. `listId` is a string of at most 1,000 UTF-16 code units and follows a renamed definition. |
| `questions` | `{v, at, data}`, where `data` is the [brief answer document](briefs.md) bound to this upload. |

Each feature is an object. Unknown feature names matching the wire grammar are retained by the merge.

## Merge rule

Any removal wins. Keep the latest removal timestamp. Merge review values independently by their clocks. On equal clocks, keep the value with the lexically greater `JSON.stringify` output. Summary, questions, each list entry and unknown features use the later `at`. For Similar papers, done beats other states, then higher attempt count wins, then failed beats waiting, then the later time wins. Break remaining ties by keeping the lexically greater raw `JSON.stringify` output, preserving object property order. Repair the upload row and older notes copies from the joined record. The page merges remote state at the pinned notes commit parent and retries with a fresh read on conflict.

## Classic source

`index.html:17241-17252` (`mergeUploadReview`), `17609-17674` (path, features and merge, including `mergeUploadLists` at `17630-17638`), `17789-17822` (repair), `17923-17927` (`mergeUploadBrief`), `17985-17997` (`validateUploadBrief` and `uploadBriefValue`), `18193-18200` (`similarMerge`), `18220-18232` (`similarPapers`), `18279-18283` (`similarUnanswered`), `20352-20363` (push).

## Sample

Decrypted record.

```json
{"v":1,"id":"upload-state-up-0123456789ab","upload":"up-0123456789ab","state":{"review":{"done":true,"doneAt":"2001-02-03T00:00:00Z"}}}
```
