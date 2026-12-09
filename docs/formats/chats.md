# Encrypted chat files

## What it is

- `annotations/chats/<vault-id>/<paper-id>/catalog.json`
- `annotations/chats/<vault-id>/<paper-id>/catalog/<bucket>.json`
- `annotations/chats/<vault-id>/<paper-id>/turns/<turn-id>.json`

The shared text history and selected chat, separate from the notes index. The vault id is the first 32 lowercase hex digits of the SHA-256 of the raw vault salt. The bucket is the first two hex digits of a chat id.

## Who writes it

The unlocked owner page, using the same branch for API and bridge turns. Local API history and image bytes stay in [IndexedDB](scholar_chats.md).

## Schema version

[Vault envelope](vault.md) v1 around a v1 chat object. The page caps catalogs at 256 KiB and turns at 1 MiB.

## Fields

All records carry `v`, `kind`, `target`, `vaultId` and `paper`. The latter three must match the identity being read.

- `chat-catalog` adds `buckets`, `removed` (chat or upload id to `true`), and `active`, either null or `{chatId, anchor, clock, device}`. `anchor` is a turn id or null.
- `chat-bucket` adds `bucket` and `chats`. Each 32-hex-digit chat id maps to `{created, title, uploads, tips}`, with a finite epoch-seconds number for `created`, a title of at most 80 characters and arrays of upload ids and branch-tip turn ids.
- `chat-turn` adds `chatId`, `turnId`, nullable `parent`, positive integer `clock`, `device`, epoch-seconds `created`, `source` (`api` or `bridge`), optional `sourceId`, nullable `model`, `user`, `assistant`, `images` and `status`. `user` has `text`, `quotes` (`{text, page}` with nullable page), `mentions` (`{id, title}`) and `auto`. `assistant` has `text`. Write `images` with `count`, `pages`, `crops` and `fingerprint` (null when unknown). `status` is `complete`, `stopped` or `interrupted`.

## Merge rule

Turn ids are immutable. A duplicate id must have identical canonical JSON. Union the catalogs, turn ids, bucket ids, upload references and tombstones. Remove ancestor tips while keeping simultaneous branches. For active selection use the greater logical clock, then device string, then canonical JSON. For chat metadata choose the lexically smaller canonical entry, then keep earliest creation and merged tips and uploads. Tombstones remove chats and dependent turns. An upload removal also deletes dependent ciphertext from the current tree.

Read the vault, index and chat files at the same head. Reuse matching ciphertext, publish all changes together and retry conflicts up to four attempts. The queued save begins after a six-second quiet period. The current outbox revision must still match before acknowledgement.

## Classic source

`index.html:4617`, `24192-24243` (identity, `chatValidate` at `24202-24220` and `chatMergeCatalog` at `24226-24240`), `24253-24284` (path and persistence), `24300` (`chatNewSelected`), `24331` (`chatImages`), `24333-24379` (pinned read, write and acknowledgement), `24544-24564` (removal).

## Sample

Decrypted root of an empty catalog.

```json
{"v":1,"kind":"chat-catalog","target":"example-target","vaultId":"11111111111111111111111111111111","paper":"example-paper-amber","buckets":[],"active":null,"removed":{}}
```
