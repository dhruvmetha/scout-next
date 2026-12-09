# Interests

## What it is

- `interests_database.csv`

The library's interest names, relevance levels and approval state.

## Who writes it

The worker and the owner page, including owner confirmations made through the command line.

## Schema version

Schema 1 has no `aliases` column. Schema 2 uses it to reserve old names. CLAUDE.md's interests table omits `aliases`. Classic reads and writes it when that column exists.

## Fields

Comma-separated rows with required `interest_name` and `status`. `interest_name` is the key. `category` is `application` or `method`. `relevance_mapping` names the level (`definitely`, `probably` or `mildly`, with legacy values read by the page). `status` is `confirmed`, `suggested` or `rejected`. `related_to` is a comma-separated name list. `discovered_from` and `notes` are text. `date_added` and `date_updated` are day strings. `aliases` is pipe-separated.

## Merge rule

Keep remote rows this page never loaded and take remote values on untouched fields. A local rename finds its old row by the loaded name. A remote rename is found through its aliases, and a stale duplicate folds into the renamed row. Apply alias additions/removals as deltas, preserve a concurrent remote name as an alias and reject collisions with another name or alias. Rewrite edited `related_to` entries through current remote aliases. Writes preserve the remote columns and retry Contents conflicts on the latest text.

## Classic source

`index.html:4622`, `6537-6540`, `6971-6986`, `7004` (read), `5457-5478` (alias lookup), `15547-15610` (edits), `16388-16436`, `16504-16514` (write).

## Sample

```csv
interest_name,category,relevance_mapping,status,related_to,discovered_from,date_added,date_updated,notes,aliases
Paper models,method,probably,confirmed,,manual,2001-02-03,2001-02-04,,Folded models
```
