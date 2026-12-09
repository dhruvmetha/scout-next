# Local storage

## What it is

Device settings, sign-in values and local copies of pending or shared work. The design spec section 8.2 counts 46 keys. The r49 scan includes 49 keys, including read-only legacy keys and keys accessed through constants or helpers.

## Who writes it

Classic's target setup, sign-in, settings and owner actions. The browser stores strings. Rows marked JSON are compact JSON strings. Some owner-only writes verify their readback.

## Schema version

No store-wide version. Suffixes and payload versions apply to their own keys. Keep the legacy filter and reading keys readable for migration.

## Fields

| Key | Stored value | Classic source |
| --- | --- | --- |
| `scholar_target_v1` | Lowercase `owner/repo` plus `@` and the configured branch. | `index.html:3822-3834`, `4150-4188` |
| `scholar_pat_verified_v1` | JSON `{target, fingerprint}`. | `index.html:3822`, `4192-4204` |
| `scholar_token_meta_v1` | JSON `{v: 1, fingerprint, expires, from, reminded?}`. `expires` is epoch ms or null, `from` is `pasted` or `link`, and `reminded` is a local day. | `index.html:3855-3921` |
| `scholar_token_link_v1` | Epoch ms of the new-token link tap as digits, consumed on token save and aged out after two days. | `index.html:3855-3904` |
| `gh_pat` | GitHub token string. | `index.html:3893`, `4192-4201`, `16147-16152` |
| `gh_pat_ok` | Legacy fingerprint string. `patPrint` uses 32-bit FNV-1a over JavaScript character codes, encoded unsigned in base 36. The schema 2 owner check also tracks the verified token and target in memory. | `index.html:4198-4204`, `16038-16052` |
| `claude_api_key` | Device API key string. | `index.html:24008`, `24035-24036` |
| `claude_bridge_token` | Bridge bearer string, restored on owner hydration. | `index.html:5339`, `23030-23034` |
| `claude_bridge_token_origin` | Bridge base URL that issued the bearer, stored or removed with it. | `index.html:23030`, `27148` |
| `claude_bridge_url` | Device override for the bridge base URL, read or removed by classic. | `index.html:22995-23001` |
| `claude_bridge_local_token` | Separate bearer string for the loopback copy helper, removed on sign-out. | `index.html:16148`, `27148`, `27174` |
| `scholar_library_cache_erasure` | Secondary cache fence, 16 random lowercase hex digits. Erasure tries a fresh value and can fall back to removing the old value. | `index.html:4899-4910` |
| `scholar_unpushed_v1` | JSON `{savedAt, papers?, loadedPapers?, deleted?, gone?, interests?, groups?, listDefs?, people?, daily?}`. Paper maps hold editable cells and their baselines, `deleted` holds ids, and `gone` holds full remotely deleted rows with pending work. Interest and group backups have `{rows, loadedNames, loadedFields}`. List definitions have `{rows, edits}` by id, with `{was, now}` edits. People has `edits` as `[key, edit]` pairs. Daily has `{document, restored}` with the ledger and values restored by Undo. | `index.html:5796`, `6020-6067`, `6270-6273`, `10925-10937`, `15074-15091` |
| `scholar_last_saved` | Epoch ms as digits after an acknowledged save. | `index.html:16082-16100`, `16544` |
| `scholar_last_seen_v1` | Latest acknowledged `date_found` string. | `index.html:7143-7155` |
| `scholar_requests_v1` | JSON `{v: 1, items}`. Items store `id, kind, paper, input, star, fromSimilar, at, sent, stop, stopAt, stopSent, ended, destination, status`. Terminal status keeps `state, reason, at, added, existing` with ids only. Destination starts as `{job, input, list, listId}` and can add `ids`, `waiting` and an in-flight `settling` flag. | `index.html:11748-11802`, `13665`, `13717-13757` |
| `scholar_list_meta_v1` | JSON by list name with `created, at, deleted, interest, interests`, paper id to ISO time map `added`, and dismissed paper ids in `notFor`. `interest` is the first choice or null. A deletion can also store `restore` with `ids, meta, created, definition, interest, tab` and optional `undone`. | `index.html:6135-6159`, `6318-6354`, `11419-11445`, `14314-14340` |
| `scholar_list_evidence_v1` | JSON by list name with `{filled, gone}` booleans. | `index.html:10258-10276` |
| `scholar_project_v1` | JSON `{name, filled}` for the last active project, removed when none. | `index.html:8287`, `10239-10242` |
| `scholar_list_sort` | JSON `{by, dir}` for list definitions. `by` is `name`, `created` or `updated`. `dir` is `asc` or `desc`. Default is creation ascending. | `index.html:6135`, `6373-6384` |
| `scholar_list_order` | Older list-paper order string `best`, `added` or `published`. Default `best`. | `index.html:5328`, `13100-13101`, `13345-13347` |
| `scholar_feed_sort_v1` | `best`, `latest` or `new`. Default `best`. | `index.html:8298-8300`, `8547-8553` |
| `scholar_following_sort_v1` | Same menu values. Default `new`. | `index.html:8299-8300`, `8547-8553` |
| `scholar_listpage_sort_v1` | Same menu values. Default `new`. | `index.html:8299-8300`, `8547-8553` |
| `scholar_search_sort_v1` | Same menu values. Default `best`. | `index.html:8299-8300`, `8547-8553` |
| `scholar_filters_v1` | Legacy JSON for `foryou`, `following`, `list` and `search` with `venue` arrays and year arrays. | `index.html:8305`, `8634-8639`, `8697-8709` |
| `scholar_filters_v2` | Same screen map. `venue` is an array of up to 200 unique strings on load. `year` is `{mode: "any"}`, `{mode: "since", since}` or `{mode: "range", from, to}` with integer years. | `index.html:8305`, `8634-8639`, `8697-8709` |
| `scholar_reader_pos_v1` | Legacy JSON map of paper ids to page numbers. Classic reads it for migration or as a fallback. | `index.html:16600`, `19465-19470`, `19507` |
| `scholar_reading_v1` | JSON by paper id with `{pos, pages, at, dev, done?}`. Cursor and page count are numbers, `at` is an ISO time, `dev` is a device label, `done` is optional boolean. | `index.html:19445-19488`, `19581-19607` |
| `scholar_recent_reads` | JSON array of up to 60 `{id, t}` pairs, most recent first, with epoch ms. | `index.html:23635-23637` |
| `scholar_reader_dark` | String `true` or `false`, with dark on only for `true`. | `index.html:7069`, `16600`, `18946`, `19748` |
| `scholar_pencil_v1` | JSON `{mode, hl, color, size}`. Modes `read/hl/write`, highlight colors or `note`, pen colors `black/ink/red/blue`, sizes `fine/medium/bold`. | `index.html:21718-21735` |
| `scholar_pen_hl` | Highlight color `orange/green/blue/red/purple`. Default `orange`. | `index.html:19973`, `21736-21737` |
| `scholar_hw_color` | Handwriting pen color name from `PEN_COLORS`. Default `black`. | `index.html:22699`, `22723` |
| `scholar_panel_layout` | JSON `{mode?, first?, split?}`. Modes `tabs/stack/side`, first pane `chat` or `notes`, divisor ratio clamped to 0.2 to 0.8. | `index.html:5328`, `22163-22209` |
| `scholar_panel_frac` | Decimal string for panel width divided by viewport width in normal mode. | `index.html:22273-22283` |
| `scholar_panel_frac_side` | The same fraction for side-by-side mode. | `index.html:22273-22283` |
| `scholar_panel_tab` | `chat` or `notes`. Default `notes`. | `index.html:5328`, `23011-23013` |
| `scholar_rn_sort` | Notes panel order `page` or `recent`. Default `page`. | `index.html:5328`, `22417-22423` |
| `scout_text_read_v1` | Reading scale as a string from `1/1.1/1.2/1.35/1.5`. Default `1`. | `index.html:4114-4129` |
| `scout_text_notes_v1` | Notes scale with the same values and default. | `index.html:4114-4129` |
| `scout_chat_text_v1` | Pixel size string `13.5/15/16.5/18/20`. Default `15`. | `index.html:23120-23124`, `23186` |
| `chat_effort` | Effort string `low/medium/high/xhigh/max`. Default `medium`. | `index.html:23003`, `23307-23314` |
| `scholar_review_folders_v1` | JSON folder map in the [review folder](review-folders.md) shape. | `index.html:17223-17240`, `17312-17315` |
| `scholar_uploads_v1` | JSON by upload id. Live rows have `title`, `titleGuess`, `fp`, `contentHash`, `added` and `updated`, optional `titleAt` and `renamed`, plus the review, brief, similar and lists fields described in [upload state](upload-state.md). A removed row is only `{deleted: true, updated}`. Classic keeps this local row map as readable JSON. The copies in the data repo are encrypted. | `index.html:17831`, `17898-17936`, `18844`, `18909`, `18925-18935` (`removeUploadNow`) |
| `scholar_upload_removals_v1` | JSON cleanup jobs by upload id with boolean progress `pdf, notes, notesQueued?, bridge, chats, remote?`. `remote` records encrypted PDF cleanup. | `index.html:17831-17880` |
| `scholar_upload_brief_tries_v1` | JSON by upload id with `{tries, at, running, failed}`. `at` is epoch ms. | `index.html:17983-18023`, `18078-18132` |
| `scholar_similar_keys_v1` | JSON by upload id with `{target, pub, request, privateKey}`. `pub` and `request` are the sealing key and request shapes, `privateKey` is the one-time private JWK. | `index.html:18189`, `18201-18218`, `18319-18357` |
| `scholar_upload_pdf_sync_v1` | JSON `{vault, ids}`, with fetched upload ids mapped to the verified PDF's SHA-256. The vault must match before using the marks. | `index.html:18442`, `18477-18481`, `18567`, `18647-18656` |

## Merge rule

Settings replace their own values on this device. Load v1 filters only when v2 is absent, converting valid years to their minimum and maximum or defaulting to any time. Migrate legacy reader pages once, using recent reads to supply timestamps. Reading and list metadata merge with the encrypted index by their own `at`. Recent reads move the current paper to the front.

Restore pending changes against the freshly loaded baseline, keeping new remote rows and pending differences. A successful push or explicit reset clears the pending backup. Remove terminal request records after two days unless a destination still needs them. The ordinary retained cap is 20 records, with unresolved destinations kept separately from that cap.

Merge upload rows by id. Tombstones win. The newer `updated` supplies general fields and `titleAt` resolves title edits separately from summary edits. Features use their own clocks from [upload state](upload-state.md). Review folders merge by id with their own rule. Keep removal progress until every leg completes. Forget a Similar papers exchange key when its lookup finishes or is canceled.

## Classic source

The field table points to each key's declarations and use. `index.html:4107-4149` checks writes. `5415` handles authorization changes across tabs. `6056-6128` restores pending work. `19459-19488` merges reading progress.

## Sample

Value of `scholar_filters_v2`, shown before string storage.

```json
{"foryou":{"venue":[],"year":{"mode":"range","from":2001,"to":2002}},"following":{"venue":[],"year":{"mode":"any"}},"list":{"venue":[],"year":{"mode":"any"}},"search":{"venue":[],"year":{"mode":"any"}}}
```
