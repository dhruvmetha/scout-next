# Groups

## What it is

- `groups_database.csv`

Topic definitions used by paper tags and the topic chooser.

## Who writes it

The worker and the owner page.

## Schema version

No version field. The reader requires `group_name` and `status`.

## Fields

Pipe-separated rows. CLAUDE.md calls this CSV. Classic explicitly uses a pipe for both parse and save. `group_name` is the name used by paper tags. `status` is `confirmed`, `suggested` or `rejected`. `description` and `notes` are text, `display_order` is an integer string and `date_added` is a day string.

## Merge rule

Match by `group_name`. Apply local field edits against the loaded row, take updated remote values for untouched cells and keep remote rows added since the read. Keep the remote header. Writes end in CRLF and retry Contents conflicts on the latest text.

## Classic source

`index.html:4622`, `6537-6540`, `6987-7005` (read and delimiter), `15628` (new row), `16247-16257`, `16393-16435`, `16515-16526` (write).

## Sample

```psv
group_name|status|description|display_order|date_added|notes
Models|confirmed|Paper models|1|2001-02-03|
```
