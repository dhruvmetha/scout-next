# Classic Scout format reference

The reference uses classic Scout r49. Line numbers refer to the released `index.html` (SHA-256 `0c1b20531cc965ce8014e03f0c0a7fc4dfb90f6f0951b7df24aae40f22228ee3`) unless a page names another file. The classic code takes precedence over `CLAUDE.md` and the design spec when they differ. Samples use made-up data. An encrypted record's sample shows its decrypted value unless the page says otherwise.

## Data repository

- [Paper metadata](papers-database.md) and [paper state](papers-state.md)
- [Interests](interests.md), [groups](groups.md) and [people](people.md)
- [Reading lists](reading-lists.md)
- [Daily picks](daily-current.md) and [Daily decisions](daily-handled.md)
- [Weekly activity](activity.md) and [taste scores](taste.md)
- [Requests and status](requests.md) and [worker sealing key](seal.md)
- [Vault metadata and envelope](vault.md), [notes index](notes-index.md) and [paper notes](paper-notes.md)
- [Review folders](review-folders.md), [upload state](upload-state.md) and [encrypted upload PDFs](upload-pdfs.md)
- [Encrypted chat files](chats.md) and [Ten questions answers](briefs.md)

## Browser stores

- [Library cache](scholar_library_cache.md) and [library cache fence](scholar_library_cache_fence.md)
- [Kept library PDFs](scholar_kept.md) and [device PDF files](scholar_pdfs.md)
- [Local notes](scholar_notes.md), [local chats](scholar_chats.md) and [local upload state](scholar_upload_state.md)
- [Copy preferences and receipts](scholar_mycopy.md)
- [Local storage](local-storage.md), [session storage](session-storage.md) and [offline app caches](cache-storage.md)

The chat channel `scout-encrypted-chats` sends paper refresh or lock signals (`index.html:24365,24439`). Web Locks coordinate kept downloads, upload summaries, Similar papers, upload PDF sync, chat changes, API sends and Ten questions (`index.html:16829,18049,18302,18624,24287,24515,24842,25714`). These carry no stored records.

## Using the reference

The preview uses made-up data and its own `sx-preview-` storage names. Before switch day, real library access is limited to read-only inspection. The production adapters need these classic names and shapes. The spec's section 8.3 adds a write contract for the rebuild. Read all inputs at one captured head, merge and commit with that parent, then update the branch without force. Reread on conflicts and confirm the operation's own acknowledgement after a lost response. Classic's own procedures are described on each page.

The [scan](classic-scan.json) records one-based source lines for eight IndexedDB names, 49 localStorage keys, two sessionStorage keys and the literal and constructed data paths. Angle brackets mark path components supplied at runtime. The scanner is scoped to the r49 page's storage syntax. The two Cache API names come from `sw.js`.

```sh
CLASSIC_INDEX=/common/home/dm1487/robotics_research/tools/paper/index.html node scripts/scan-classic-storage.mjs
npx vitest run tests/formats
```
