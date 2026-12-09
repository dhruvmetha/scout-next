# People

## What it is

- `people_database.csv`

Private follows, dismissals and the worker's author identification.

## Who writes it

The owner page changes follow state. The worker can add identification and other metadata.

## Schema version

The header defines the layout. Older rows can have an empty or absent `episode`.

## Fields

Comma-separated. `person_key`, `display_name` and `status` are required. The key is unique, up to 80 characters, with two to eight lowercase alphanumeric groups separated by hyphens. `aliases` and `openalex_ids` are pipe-separated. OpenAlex ids are `A` followed by 4 to 15 digits. `discovered_from` and `notes` are text. `date_added` and `date_updated` are day strings. `episode` is empty or 16 lowercase hex digits. The page writes `confirmed` for a follow and `rejected` for a dismissal or unfollow. Unknown columns survive. A missing file begins as an empty table. A malformed file holds pending edits.

## Merge rule

Find the latest row by key, then its folded display name or alias. Write status and date together and add a new episode for each follow. Retain worker metadata. Undo checks that the fields still equal what its action wrote. For a row created by that action it checks every column before removing it. A conflicting Contents write rereads and merges again.

## Classic source

`index.html:4215`, `4793` (file), `14859-14934` (header and parser), `15021-15132`, `16529-16531` (merge and save).

## Sample

```csv
person_key,display_name,status,aliases,openalex_ids,discovered_from,date_added,date_updated,notes,episode
mira-example,Mira Example,confirmed,,,manual,2001-02-03,2001-02-03,,1234567890abcdef
```
