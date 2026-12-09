# Device PDF files

## What it is

`scholar_pdfs` holds originals dropped into the reader and upload originals. It also holds verified copies fetched by encrypted upload sync. CLAUDE.md's offline summary names `scholar_kept` for kept PDFs. The page uses this separate database for upload and dropped-in originals.

## Who writes it

The owner page after PDF selection or verified upload fetch. Removal and fetched-copy cleanup also write here.

## Schema version

IndexedDB version 1, object store `files`.

## Fields

Each key is a library or upload paper id. Its value is a raw `Blob`. There is no record wrapper. Upload sync source markers are in [localStorage](local-storage.md).

## Merge rule

A selected PDF replaces the Blob for its id. Upload sync verifies the remote bytes and avoids overwriting a local file. Fetched-copy cleanup checks the marked digest and leaves a local replacement alone. Removing an upload deletes its Blob. Owner changes abort an in-flight database transaction.

## Classic source

`index.html:16634-16669` (store), `18554-18571`, `18641-18653` (sync and eviction), `19877-19931` (drop-in write).

## Sample

`files["example-paper-amber"]` is an `application/pdf` Blob containing the made-up original PDF bytes.
