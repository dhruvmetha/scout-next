# Ten questions answers

## What it is

- `briefs/_index.json`
- `briefs/<paper-id>.json`

The shared index and saved answers for library papers. Upload answers use the same answer shape inside [encrypted upload state](upload-state.md).

## Who writes it

The owner page commits library answers and their index. The worker leaves the files alone. The page loads `brief_recipe.json` from the app deployment for the current questions and instructions.

## Schema version

`schema: 1` for both files. `recipe` is `brief-v` and one to four digits, currently `brief-v3`. Earlier recipes remain readable. The index cap is 2 MiB. The page sets no fixed byte cap on one answer document.

## Fields

- Index `{schema, recipe, questions, built_at, papers}`. `questions` is ten `{n, key, label}` objects, numbered 1 through 10 with unique keys. The current recipe must match the page's exact labels and keys. `papers` maps paper ids to `{outcome, at, file}`. `file` is null for unanswered outcomes or contains `{recipe, sha256, bytes, at, model, effort, source_url, source_sha256, truncated, pages_supplied, pages_total, current}`. `sha256` and `bytes` cover the exact answer bytes. The legacy no-answer outcomes remain readable.
- Answer `{schema, paper, recipe, model, effort, instructions_sha256, answered_at, title, source, answers}`. `source` is `{url, sha256, bytes, pages_total, pages_supplied, chars, truncated}`. The count of supplied pages is at least one and truncation means fewer supplied than total. `answers` is ten numbered `{n, key, label, answer}` objects. `answer` is nonempty Markdown text, with legacy citations stripped for display. A library file requires a non-upload paper id matching the filename. Upload answers use their upload id.

## Merge rule

Read the index at the commit parent. An existing answered entry wins after its file is verified against the index digest. Otherwise keep other entries, update the recipe metadata and publish the new answer and index together. Retry up to three attempts on conflict. On read, an absent index permits a by-id read. When the index and file disagree, reread both once and refuse a second mismatch.

## Classic source

`index.html:4627-4628` (paths and caps), `25607-25617` (app recipe), `25778-25807` (commit), `26029-26054`, `26110-26207` (validation and read).

## Sample

An older index with ten made-up labels and no answers.

```json
{"schema":1,"recipe":"brief-v1","built_at":"2001-02-03T00:00:00Z","questions":[
  {"n":1,"key":"a","label":"What was folded?"},
  {"n":2,"key":"b","label":"Who folded it?"},
  {"n":3,"key":"c","label":"Which paper was used?"},
  {"n":4,"key":"d","label":"Which fold came first?"},
  {"n":5,"key":"e","label":"What did it show?"},
  {"n":6,"key":"f","label":"What earlier folds were tried?"},
  {"n":7,"key":"g","label":"How long did it take?"},
  {"n":8,"key":"h","label":"Can the fold be reused?"},
  {"n":9,"key":"i","label":"When did the fold tear?"},
  {"n":10,"key":"j","label":"What should be tried next?"}
],"papers":{}}
```
