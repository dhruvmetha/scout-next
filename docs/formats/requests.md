# Requests and status

## What it is

- `requests/<request-id>.json`
- `requests/<request-id>.stop.json`
- `requests/<request-id>.status.json`

The private worker inbox for adding a paper or finding papers similar to an upload. Each id is 32 lowercase hex digits.

## Who writes it

The owner page creates requests and stop files. The worker writes status and retires finished request files.

## Schema version

`schema: 1` in each document. The page still reads legacy `brief` requests. New answers to Ten questions use the device API.

## Fields

- Add request `{schema, id, kind: "add", input, star, at}`. Replace each C0, DEL and C1 control in the input with a space, then trim. If it exceeds 2,000 UTF-8 bytes, cut between characters and trim again. `star` is a legacy boolean. `at` and `next_at` timestamps use UTC seconds.
- Similar request `{schema, id, kind: "similar", at, key_id, public_key, nonce, ciphertext}`. The sealed object holds `title` and `abstract`. See [worker sealing key](seal.md) for the encryption and encoding.
- Stop `{schema, id, at}`.
- Status `{schema, id, kind, state, reason, at, next_at}` with nullable `next_at`. Add and legacy brief status can also carry `paper`, `added` (up to 20 `{id, title}` entries) and `existing` (up to 20 ids). States are `waiting`, `working`, `retrying`, `done`, `stopped` and `failed`. Similar status excludes `stopped` and permits `sealed` with `{key_id, nonce, ciphertext}`. A successful decrypted result has `{state: "done", papers}`. See `similarPapers` for the result fields.

## Merge rule

Requests and stops are create-only. After a 422, acknowledge only if readback bytes match the original bytes. Reuse the same id and payload on retry. For ordinary requests, cap status blobs at 8 KiB, read changed blobs by SHA, verify the bytes, and adopt valid status for the same id and kind. Unrecognized reasons become empty strings. Similar status is bound to the device's matching request and one-time key. An ended request that disappears can be forgotten.

## Classic source

`index.html:13664-13789` (path, JSON and write, including `requestInputFit` at `13693-13699`), `13799-13839` (status), `18141-18187`, `18220-18258`, `18319-18358` (sealed request and reply).

## Sample

```json
{"schema":1,"id":"0123456789abcdef0123456789abcdef","kind":"add","input":"Folding paper moons","star":false,"at":"2001-02-03T00:00:00Z"}
```
