# Encrypted upload PDFs

## What it is

- `annotations/uploads/<vault-id>/<upload-id>/manifest.json`
- `annotations/uploads/<vault-id>/<upload-id>/<part-id>.bin`

The synced original of an uploaded PDF. The vault id is the first 32 lowercase hex digits of the SHA-256 of the raw vault salt. Part filenames use 32 random lowercase hex digits.

## Who writes it

The online owner page with notes unlocked. The same page removes the files after an upload removal.

## Schema version

[Vault envelope](vault.md) v1 for the manifest, with a 256 KiB cap on the encrypted manifest file. Its decrypted `v` and the binary part's authenticated context version are both 1.

## Fields

The decrypted manifest is `{v, kind: "upload-pdf", vaultId, upload, size, hash, nonce, parts}`. `size` counts plaintext bytes, up to 100 MiB. `hash` is the SHA-256 of the whole PDF. `nonce` is 32 lowercase hex digits. `parts` is an ordered list of 1 to 1,024 `{sha, size}` entries. Each `sha` is the Git blob SHA-1 of the sealed part, including the IV and tag. Each `size` is the plaintext byte count, from 1 byte to 16 MiB. Normal parts are 4 MiB, with a smaller last part. The reader checks that the lengths add up.

A binary part is 12 raw IV bytes followed by AES-GCM ciphertext and the 16-byte tag. Seal each part directly with the notes vault key (`c.key`). The UTF-8 additional data is `scout-upload-pdf/1/<vault-id>/<upload-id>/<nonce>/<zero-based-index>/<part-count>`. Verify sealed length and Git blob SHA before decrypting, then plaintext length and final SHA-256.

## Merge rule

Publish manifest and blobs in one commit on a pinned head. If the folder has any entries on reread, its existing publication wins. Never publish a pending removal or a local PDF that disagrees with its recorded content hash. Removal deletes the upload's encrypted files across vault namespaces. A fetched local copy is marked by hash so cleanup cannot remove a replacement dropped in by the owner.

## Classic source

`index.html:4616-4618` (`privatePathCap`), `18442-18500` (paths and `upPdfCapture` at `18449-18452`), `18501-18527` (`upPdfPublish`), `18535-18554` (`upPdfFetch`), `18619-18668` (scan and cleanup).

## Sample

Decrypted manifest shape for one made-up part. The digests illustrate field widths.

```json
{"v":1,"kind":"upload-pdf","vaultId":"11111111111111111111111111111111","upload":"up-0123456789ab","size":64,"hash":"2222222222222222222222222222222222222222222222222222222222222222","nonce":"33333333333333333333333333333333","parts":[{"sha":"4444444444444444444444444444444444444444","size":64}]}
```
