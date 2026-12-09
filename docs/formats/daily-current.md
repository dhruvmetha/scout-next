# Daily picks

## What it is

- `daily/current.json`

The worker's current picks, with papers joined from the library by id. The page keeps this manifest in memory.

## Who writes it

The worker. The page rejects writes to this path.

## Schema version

`schema: 1`. Limit 1 MiB. Duplicate object keys and numbers written as decimals or exponents are rejected.

## Fields

- `day` is a calendar day, `generated_at` is a UTC timestamp with seconds, and `library_commit` is a 40-digit lowercase Git hash.
- `generation` is the lowercase SHA-256 of the canonical JSON without `generation`, with object keys sorted recursively and compact encoding. `handled_sha256` binds the worker's input ledger. It can differ from the owner's latest ledger.
- `blocked` is a sorted, unique list of 64-digit pool hashes. `sections` contains `{interest, level, cards}` with at most ten cards per interest. Levels are `definitely`, `probably`, `mildly` or `maybe`. Each card is `{paper, pool, slot}`. The paper is a library id, the pool is a 64-digit hash and the slot is 32 lowercase hex digits. No repeated interests, papers, pools or slots. A card cannot use a blocked pool.

## Merge rule

Replace the manifest when a valid generation is ready. While a gesture or chooser holds the old one, defer adoption. Every referenced paper must still be present. Retain owner decisions independently and use current interest settings when picking sections.

## Classic source

`index.html:4619`, `10546-10649` (validation, hash, read and replacement), `16183` (write guard).

## Sample

```json
{"blocked":[],"day":"2001-02-03","generated_at":"2001-02-03T00:00:00Z","handled_sha256":"9a55af86540564011503656358a9eba0046d507acb9a32b5717c86a90a2f4ecd","library_commit":"1111111111111111111111111111111111111111","schema":1,"sections":[],"generation":"07005d0995d6de96b920c16b8b6bfad994698a15e495686f6a3dc2cc0b84918f"}
```
