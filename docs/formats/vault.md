# Notes vault

## What it is

- `annotations/_vault.json`

The metadata used to unlock the notes vault. The vault also protects uploads and chat.

## Who writes it

The owner page creates it during password setup and sets the local copy after a reset. The page reads and checks it again around private writes.

## Schema version

Metadata `v: 1` and encrypted envelope `v: 1`.

## Fields

Metadata has `{v, kdf, iter, salt, check, updated}`. `kdf` is `PBKDF2-SHA256`, `iter` is 600000 on new vaults and the stored positive integer is used on read, and `salt` is 16 bytes in canonical padded base64. `check` encrypts the JSON string `"scholar-notes-v1"`.

Derive a non-extractable 256-bit AES-GCM key from the UTF-8 passphrase and decoded salt. The shared envelope is `{v, iv, ct, updated}`. Encrypt compact UTF-8 JSON with a fresh random 12-byte IV. `iv` and `ct` are canonical padded base64. `ct` ends in the 16-byte authentication tag. `updated` is a date string, written as an ISO timestamp.

## Merge rule

There is one vault, with no fieldwise merge. Creation first checks for existing remote metadata and uses a create-only write. If a different salt appears, the stale vault's remembered key and encrypted local state cannot carry into the new vault. Notes, upload files and chats have their own merge rules.

## Classic source

`index.html:19972-19996` (encryption), `20103-20110` (validation), `20425-20475` (load and remember), `20559-20624` (create and reset), `24335` (chat vault check).

## Sample

This check decrypts with the made-up passphrase `example-passphrase`.

```json
{"v":1,"kdf":"PBKDF2-SHA256","iter":600000,"salt":"C0nde8RVel19KKb1j9E5Bg==","check":{"v":1,"iv":"UAu1x5Li8ChYj/vc","ct":"8RbfEATXm44DogasBa9sUlN+nHAISEuI1EhSne6/OzDC9w==","updated":"2001-02-03T00:00:00.000Z"},"updated":"2001-02-03T00:00:00.000Z"}
```
