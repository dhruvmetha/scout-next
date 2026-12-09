# Local notes

## What it is

`scholar_notes` keeps encrypted note files and the remembered notes key.

## Who writes it

The private owner page, including unlocked edits, validated remote reads and acknowledgement of pushes.

## Schema version

IndexedDB version 1 with object stores `files` and `keys`. File envelopes and the vault metadata use [vault v1](vault.md).

## Fields

- `files` keys are filenames relative to `annotations/`. Each value is `{env, sha, base, dirty}`. `env` is a vault envelope or the vault metadata, `sha` is a Git blob SHA or null, `base` is the remote envelope's `updated` time or null, and `dirty` is a boolean.
- `keys` uses the single key `k` for `{key, salt}`. The key is a non-extractable `CryptoKey` and salt is in the same encoding as vault metadata.

## Merge rule

Keep dirty local files on read. A checked remote file at least as new as the captured clean local file may replace it if the local record still matches. A save of the index, folders or a live upload's paper notes retries local merges if another tab saved while encryption ran. On push use the encrypted file's own merge rule against the pinned remote copy. After a push, compare ciphertext to the version sent. A newer local edit stays dirty with its base cleared. Lock forgets the remembered key and vault reset clears old local records.

## Classic source

`index.html:19998-20043` (stores and transactions), `20208-20261` (read and save), `20363-20406` (merge and acknowledgement), `20457-20475`, `20578-20581`, `20609-20622`, `20696` (key lifecycle).

## Sample

Decrypted shapes are in the [vault](vault.md), [notes index](notes-index.md) and [paper notes](paper-notes.md) pages. This is the record wrapper with a dummy envelope.

```json
{"env":{"v":1,"iv":"AAAAAAAAAAAAAAAA","ct":"AAAAAAAAAAAAAAAAAAAAAA==","updated":"2001-02-03T00:00:00Z"},"sha":null,"base":null,"dirty":true}
```
