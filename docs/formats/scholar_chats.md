# Local chats

## What it is

`scholar_chats` holds local chat history, encrypted sync records, API protocol state and image data.

## Who writes it

The unlocked owner page. The bridge's own session storage lives outside the browser.

## Schema version

IndexedDB version 2. The v1 `chats` and `history` stores remain for migration. Synced values use the [chat file formats](chats.md).

## Fields

- `chats` uses the paper id. `history` uses a key prefixed with the paper id and a dot. Legacy rows carry `paper`, `id`, `revision`, `system`, `tools`, `mixed`, `model`, `api`, `shown`, `usage`, `turnIds`, `ts` and may have `pending`.
- `catalogs` and `turns` key by Git path and hold `{env, dirty, path}`. Turn rows also have `chatKey` (the chat path prefix plus chat id) and, when dirty, `pendingKey` (the paper's chat path prefix). The indexes `byChat` and `byPending` use those fields.
- `outbox` keys by paper chat path prefix. Values have `revision`, `notBefore` (epoch milliseconds) and optional `deletions` (Git paths). `meta` holds `device` (32 hex digits) and `clock` (the integer logical clock).
- `runtime` keys by chat path prefix, chat id and tip id (or `empty`). Its `chat-runtime` envelope contains the common chat identity, `chatId`, nullable `tip`, `fingerprint` of the canonical turns and `row`. The row includes legacy API fields plus any `pending` acceptance and `checkpoint` text. A pending acceptance binds its turn ids, expected array lengths and revision, parent, clock, device, creation time, image info, model and status.
- `images` uses the chat path prefix, chat id and a 32-hex-digit digest of image media type and data. A value is an `application/json` Blob of a vault envelope. Its plaintext has `target`, `vaultId`, `paper`, `chatId` and the original base64 `source`. The runtime stores `{type: "scout-local", id}` in place of that source.

## Merge rule

Migrate v1 rows to deterministic turns and encrypted runtime, then remove the legacy rows in the same transaction after checking they still match. Retain safe legacy API blocks, otherwise rebuild from canonical text. A changed turn fingerprint or missing image also requires text replay. Reopening history never calls a model. Reload recovery commits the checkpoint as interrupted without resending. Outbox acknowledgement only clears the published revision. The clock increments transactionally above both its stored and observed values.

## Classic source

`index.html:24072-24137` (stores and runtime writes), `24252-24284` (stored rows and outbox), `24311-24331` (runtime and migration), `24370`, `24513-24542`, `24567-24586` (acknowledgement, recovery, clock and images).

## Sample

Outbox value for a made-up change.

```json
{"revision":1,"notBefore":981158406000}
```
