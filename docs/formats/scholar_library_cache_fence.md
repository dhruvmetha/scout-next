# Library cache fence

## What it is

`scholar_library_cache_fence` is the counter that keeps an older tab from reopening or writing a deleted [library cache](scholar_library_cache.md).

## Who writes it

The private owner page advances the counter during cache erasure. Sign-in checks capture it and cache users reread it.

## Schema version

IndexedDB version 1, object store `fence`.

## Fields

Key `generation` holds a nonnegative safe integer. An absent record reads as zero. The companion key `scholar_library_cache_erasure` in [localStorage](local-storage.md) is the secondary fence.

## Merge rule

Increment inside a read-write transaction before deleting the library cache. This database survives the deletion. Open the cache connection before checking both fences and use that same connection for the transaction. A mismatch or invalid counter prevents use of the old cache. Erasure is confirmed only after deletion and at least one fence moves.

## Classic source

`index.html:4836-4910` (counter and secondary fence), `4911-4938` (check), `4976-4989` (transaction), `5035-5081` (erase).

## Sample

Value at `generation` after the first successful increment.

```json
1
```
