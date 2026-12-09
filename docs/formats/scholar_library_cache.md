# Library cache

## What it is

`scholar_library_cache` stores encrypted exact Git blob bytes for private library reads and an offline snapshot.

## Who writes it

The private owner page after verified reads or acknowledged saves. Erasure is coordinated with the [fence database](scholar_library_cache_fence.md).

## Schema version

IndexedDB version 1, object store `entries`. Record format `git-blob/aes-256-gcm/v1`. The decrypted snapshot manifest has `v: 1`.

## Fields

- `key` stores `{key}` with a structured-cloned non-extractable AES-256-GCM `CryptoKey`.
- `file:<path>` holds `{format, target, branch, path, sha, size, iv, ct}`. `sha` is the Git blob SHA-1, `size` is the original byte size, `iv` is a 12-byte `Uint8Array` and `ct` is an `ArrayBuffer`. The allowed paths are the three library tables, paper state, people, reading lists and the Daily owner ledger.
- `snapshot:<path>` uses the same record shape for cold start. `manifest` uses the same format, target and branch, with `path: "#manifest"` and a 32-hex-digit `revision` in place of `sha`. Its decrypted `{v, at, files}` uses epoch milliseconds and maps the six cold-start paths to `{sha, size}`. Optional absent files are null and unread people can be `"unread"`. The Daily ledger is cached only in the regular file records. The Daily manifest stays in memory.
- Additional data is UTF-8 compact JSON `[database, format, target, branch, path, sha, size]` with empty SHA for `#manifest`.

## Merge rule

Verify target, branch, hash and size on use. Replace a regular record by path after verification. Publish a complete offline snapshot and its manifest atomically under a revision check. After an acknowledged save, update only the matching snapshot file and manifest without moving expiry. An already advanced file wins over a stale save. Cold start requires a manifest younger than 14 days and offline authorization. Before any transaction use the captured [erasure fences](scholar_library_cache_fence.md).

## Classic source

`index.html:4792-4829` (file paths and format), `4951-5034` (store and records), `5094-5179` (snapshot and expiry), `5213-5288` (write and read).

## Sample

One decrypted manifest entry. The full manifest carries the other five cold-start paths too.

```json
{"papers_database.csv":{"sha":"1111111111111111111111111111111111111111","size":64}}
```
