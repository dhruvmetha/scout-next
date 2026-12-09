# Worker sealing key

## What it is

- `seal/arrakis.json`

The public half of the worker key for sealed Similar papers exchanges.

## Who writes it

The worker publishes it. The page reads and checks the public half and keeps it in memory.

## Schema version

`schema: 1`. Limit 4,096 bytes.

## Fields

The exact keys are `schema`, `algorithm`, `key_id` and `public_key`. `algorithm` is `P256-HKDF-SHA256-A256GCM`. `public_key` is the unpadded base64url encoding of the raw P-256 point, 65 bytes. `key_id` is the first 32 lowercase hex digits of the SHA-256 of that point.

The browser uses a new P-256 key pair per exchange. The context is `scout-similar-v1`, id, key id, timestamp and the browser public point, joined by LF. The shared ECDH bits feed HKDF-SHA256 with the context hash as salt and `scout-similar-v1/request` or `scout-similar-v1/response` as info. AES-256-GCM uses the context plus LF and the matching label as additional data. Nonces are 12 bytes and the tag is 128 bits. The exchanged binary fields are unpadded base64url.

## Merge rule

Use the exact public key that belongs to the request. A reload status invalidates the cached key and permits one refresh for that lookup. Public keys and replies must agree with the original key id.

## Classic source

`index.html:4631`, `16185` (path and write guard), `18141-18187` (encoding and binding), `18214-18218`, `18328-18341` (reload and reply).

## Sample

```json
{"schema":1,"algorithm":"P256-HKDF-SHA256-A256GCM","key_id":"f7ceabdd7eff45b57134f7f72c20bbba","public_key":"BJ4F6srW4xVmQ67XhfMUAWFnE1Rvl-TGwW49Coano3yg9A4alKS9M1iiK6nRpZNRvtPCWcsyzWQ0BlTFIa_Oet0"}
```
