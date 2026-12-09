# Paper metadata

## What it is

- `papers_database.csv`

The library's table of published papers. The private library reads it with the owner state at the same commit.

## Who writes it

The worker writes paper metadata. The owner page writes editable cells here in layouts 1 to 4 and in [paper state](papers-state.md) in layout 5.

## Schema version

Layout 5 has all six machine columns below and none of the twelve owner columns. Classic treats earlier headers as layout 4 for file selection. Layout 5 requires a live owner state file and private authorization.

## Fields

- `id` and `title` are required. The parser drops rows with either cell blank. The other bibliographic cells are `authors`, `venue`, `publishing_date`, `url`, `date_found`, `source_mode`, `headline`, `summary`, `abstract` and `notes`. Dates and values are CSV strings. `notes` is the worker's triage text.
- `relevance_tier` is a fallback. `matched_interests` is a pipe-separated set of names and `residual_score` is the score adjustment. Strength maps use `name=value` entries separated by pipes. A strength can be `about`, `partly`, `touches` or an owner override of `none`.
- The six machine columns are `arxiv_id`, `doi`, `source_ref`, `machine_strengths`, `machine_topics` and `machine_pdf_url`. The projected view combines machine strengths with owner overrides, unions machine and owner topics minus `topics_removed`, and picks the owner's PDF URL, then the machine URL unless removed, then arXiv.
- Earlier layouts can carry the twelve columns in [paper state](papers-state.md) in this file. `topics_removed` and `pdf_removed` arrive with schema 2, `hide_reason` with schema 3 and `is_passed` with schema 4. Some legacy headers also lack `user_notes`. CLAUDE.md's database table mixes worker and owner fields and omits the split columns. The r49 header check and merge define the live layout.

## Merge rule

Use the current remote header and rows. Keep new worker rows and all untouched remote cells. Apply only the local owner edits since the loaded row, with the deltas in [paper state](papers-state.md). In legacy layout, defer edits to schema-gated columns until the worker adds them. Other missing editable columns can be added when used. A locally deleted row drops out. A remotely deleted row with local edits stays pending without being reinserted. A Contents conflict rereads the paper/state pair before retrying. Daily changes use the paired commit in [Daily decisions](daily-handled.md). The legacy public loader uses greatest `date_found` to compare snapshots, with ties going to GitHub.

## Classic source

`index.html:4621`, `4708-4766` (reads), `5440-5454` (projection), `5796-5930` (layouts), `5970-6009` (save target and retry), `6440-6453` (parse and freshness), `16257-16322` (legacy write).

## Sample

```csv
id,title,authors,venue,publishing_date,url,date_found,source_mode,relevance_tier,matched_interests,residual_score,headline,summary,abstract,notes,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url
example-paper-amber,Folding paper moons,Mira Example,,Jan 2001,https://example.invalid/moons,2001-02-03,manual,probably,Paper models,0,Moons fold flat,We tested a paper model.,A study of paper moons.,Matches the sample topic.,,,,Paper models=about,Models,
```
