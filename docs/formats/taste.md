# Taste scores

## What it is

- `taste.json`

Private worker scores for ordering papers.

## Who writes it

The worker. The page rejects writes.

## Schema version

`format: "scout-taste-v1"`. Limit 4 MiB. Duplicate object keys are rejected.

## Fields

The page pins `recipe` to `cosine-contrast-weak-pass-v1`, `model` to `Qwen/Qwen3-Embedding-0.6B`, `revision` to the value at the source below, `dim` to 1024 and `preprocessing` to `qr-scholar-v1:document:512`. `generated_at` is UTC seconds, accepted up to 48 hours old or five minutes ahead. `feedback_digest` is the lowercase SHA-256 of compact JSON of the ordered feedback rows, with each row's text replaced by its SHA-256. `counts` holds `liked` and `not_for_me`. `scores` maps up to 20,000 library ids to `[inputSha256, score]`. Scores are finite in [-1, 1]. The text hashed for each row is compact JSON `[title, abstract]`. Scores must be empty if either count is below three.

## Merge rule

Accept one snapshot after checking the digest against current feedback. Use only scores whose text hash still matches. Ignore a snapshot older than the newest accepted one. Missing, stale or invalid data puts the feed back on neutral ordering.

## Classic source

`index.html:4629`, `10389-10465` (format, validation and replacement), `16184` (write guard).

## Sample

The timestamp and hash here describe a made-up snapshot with empty feedback.

```json
{"format":"scout-taste-v1","recipe":"cosine-contrast-weak-pass-v1","model":"Qwen/Qwen3-Embedding-0.6B","revision":"97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3","dim":1024,"preprocessing":"qr-scholar-v1:document:512","generated_at":"2001-02-03T00:00:00Z","feedback_digest":"4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945","counts":{"liked":0,"not_for_me":0},"scores":{}}
```
