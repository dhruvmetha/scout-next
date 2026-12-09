# Kept library PDFs

## What it is

`scholar_kept` keeps downloaded library PDFs for offline reading.

## Who writes it

The owner page downloads wanted papers, or keeps them at the owner's request.

## Schema version

IndexedDB version 1, with `pdfs`, `meta` and `fails`.

## Fields

- `pdfs` maps paper id to a `Blob`.
- `meta` maps paper id to `{id, src, size, at, how}`, where `src` is the PDF URL, `size` is bytes and `at` is an ISO timestamp or empty for a pending manual keep. `how` is `hand` or `set`. The special key `#storage` stores `{persistAsked: true}`.
- `fails` maps paper id to `{id, src, n, next}`, with `n` the failure count for that source and `next` an epoch-millisecond deadline. `#download` stores `{next}` for the shared download throttle.

## Merge rule

An accepted download replaces the record only while that source is still wanted. Write its PDF and metadata atomically and clear its failure entry. An online read ignores a copy for an old source. Manual keep survives changes to automatic eligibility. Removing a kept copy deletes its Blob and metadata together. The shared download lock and throttle coordinate tabs.

## Classic source

`index.html:16677-16704` (stores), `16766-16799` (keep and removal), `16829-16894` (locks, fields, retry and read).

## Sample

Metadata for a made-up library PDF.

```json
{"id":"example-paper-amber","src":"https://example.invalid/moons.pdf","size":256,"at":"2001-02-03T00:00:00.000Z","how":"hand"}
```
