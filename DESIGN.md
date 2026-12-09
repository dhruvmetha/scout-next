# Scout design rules

Approved by Dhruv on 9 December 2026, with the calls in `DESIGN.md` section 6: "Okay go for it".

## How to read this file

- Every rule names its source and the check that enforces it. A check is a lint rule, a named test or review.
- A rule changes only on Dhruv's words. The change is recorded here with the date and his words.
- Where a rule and a screen disagree, the screen changes.
- The full design document is `docs/superpowers/specs/2026-12-09-scout-frontend-rebuild-design.md` in the classic repo. It holds the reasons. This file holds the rules.

## 1. Product rules

These come from the 6 November principles, the December overrides and section 6.5 of the design document.

1. **Simple screens.** A screen shows the takeaway, the paper title, the authors and a few useful controls. No count or reason lines under items, no explanations of how Scout works, no duplicate controls.
2. **No technical text on screen.** Plain sentences only. Failures say what happened and what to do, without codes or internals.
3. **One component per role.** A second component for a job one already does is refused in review, and a replaced component is deleted in the same change.
4. **Menus open at their button.** ⋯ and every other menu opens as a dropdown anchored to its button and stays above neighbouring panels. No centred option dialogs.
5. **Phone choices and forms use sheets.** On a phone, a choice or a form (save, rename, confirm, password) is a sheet from the bottom with safe-area padding and a clear action.
6. **The drawer slides over an unchanged page.** No permanent rail, tint or blur. Outside tap, Escape and Back close it.
7. **Loading shapes match their page.** A loading state uses the same layout as the loaded page: its bar, columns, rows and footer.
8. **Undo for every add, remove, rename and delete.** Undo restores only that action's change and keeps later work.
9. **No keyboard shortcuts.** Ordinary focus, activation, dismissal and text editing still work.
10. **One typeface.** Inter for everything, chat included (Dhruv, 9 December: "Yes, one font overall makes sense right?").
11. **Themes.** Light, Dark and System for the whole app, Daily included. Dark is the default. A menu or sheet opened from a screen takes that screen's theme.
12. **Consistency.** The same kind of thing behaves the same way on every surface (Dhruv, 9 December: "Make sure we maintain consistency across different functionalities").

## 2. One paper flow

From section 6.8 of the design document. Every paper, wherever it appears, uses these components and no variants.

1. **Post.** PaperPost shows the one-line takeaway, then the paper title, then the authors, then the main figure or video, then the ActionRow: Pass, Save, Mark read. There is no Read button. A tap anywhere else opens the Overview.
2. **Search.** A word in the title counts most, then the takeaway, then authors, then venue, then summary, abstract and notes. A pasted full title puts that paper first.
3. **Overview** (`#paper/<id>`). Takeaway, title, authors, then the video or main figure, summary, abstract, figures, Ten questions and Relevance. No notes. Its foot is the ActionRow: Pass, Save, Mark read, download, more.
4. **Paper** (`#paper/<id>/read`). The PDF and one ReaderPanel with Chat | Notes tabs and one close button. While the panel is closed, the ask bar sits at the PDF's foot: an "Ask about this paper" field and a Notes button. On a phone the panel is a sheet that drags up to full screen; from 820 px it sits on the right and the list hides. The page number is a chip at the PDF's bottom left. Paper has no ActionRow.
5. **Notes are written only in Paper.** Any "add a note" action opens Paper with Notes showing.
6. **The switch.** A ViewSwitch, "Overview | Paper", sits at the top of both at every width. It replaces the address, so Back returns to where the paper was opened. Switching keeps the PDF's page and zoom and the Overview's scroll.
7. **Where it applies.** For you, Following, list pages, search, the paper groups on Lists, Daily, To review uploads, Similar papers, related papers and share links.
8. **Daily.** Daily's card is the Overview with the same ViewSwitch and ActionRow.
9. **Uploads.** An upload keeps Pass disabled.
10. **Chat and Notes are tabs only.** Stacked and side-by-side layouts and pane dragging are removed on purpose (Dhruv, 9 December: "Tabs is fine i guess").

## 3. Tokens

Three tiers, after GitHub Primer and the Design Tokens Community Group format:

1. **Primitives.** Raw ramps and scales. Components never use them.
2. **Roles.** What a value is for. Components use only these.
3. **Component tokens.** A decision that belongs to one component, named after it.

The token source is DTCG JSON in `src/tokens`. Style Dictionary builds it into CSS variables and TypeScript role names. A raw value anywhere else fails lint.

### Colour roles

CSS name `--color-<role>`. Every role has a dark and a light value.

| Role | Dark | Light | Use |
|---|---|---|---|
| bg-canvas | #000000 | #ffffff | the page |
| bg-surface | #16181c | #f7f9fa | cards, panes, the ask bar |
| bg-raised | #202327 | #eff3f4 | hover, pressed, fields |
| bg-overlay | #202327 | #ffffff | menus and sheets |
| text-primary | #e7e9ea | #0f1419 | text |
| text-secondary | #8b9096 | #536471 | authors, dates, hints |
| text-on-accent | #0f1419 | #ffffff | text on the blue button |
| divider | #2f3336 | #eff3f4 | lines between rows, never a field's only edge |
| field-edge | #71767b | #7d8b96 | the edge of a field or control |
| accent | #1d9bf0 | #0b6bb0 | the one accent |
| danger | #f4877f | #b3261e | destructive actions and failures |
| success | #81c995 | #137333 | saved and done |
| selected | rgba(29,155,240,0.16) | rgba(11,107,176,0.10) | a selected row or chip |
| focus-ring | #1d9bf0 | #0b6bb0 | the keyboard focus ring |

Checked on 9 December. Text pairs reach 4.5:1 on every background they sit on; the lowest is dark secondary text on bg-raised at 4.90:1. Field edges and the focus ring reach 3:1 on canvas and surface; the lowest is the light field edge on bg-surface at 3.31:1. Dark secondary text is #8b9096, never #71767b, which fails on the surfaces.

### Type roles

Inter. CSS names `--type-<role>-size`, `-line`, `-weight` and `-tracking`. Sizes are in rem, so the text settings scale them.

| Role | Size px | Line | Weight | Tracking | Use |
|---|---|---|---|---|---|
| display | 40 | 1.2 | 650 | -0.015em | the standalone paper title |
| title-1 | 28 | 1.2 | 650 | -0.015em | the Overview takeaway from 820 px |
| title-2 | 22 | 1.2 | 650 | -0.015em | the Overview takeaway on a phone |
| title-3 | 20 | 1.2 | 600 | normal | page and sheet titles |
| headline | 17 | 1.2 | 650 | -0.015em | the post takeaway |
| reading | 17, 18 from 820 px | 1.6 | 400 | normal | summary, abstract, captions, notes |
| body | 15 | 1.6 | 400 | normal | chat and other running text |
| callout | 16 | 1.35 | 600 | normal | tabs and section labels |
| subhead | 15 | 1.35 | 500 | normal | buttons and controls |
| footnote | 13 | 1.35 | 400 | normal | authors, venue, dates |
| caption | 12 | 1.35 | 600 | normal | chips and the page chip |
| caption-2 | 11 | 1.35 | 600 | normal | counts on badges |

Component tokens for type, from the approved mockups:
- PaperPost title: 15, line 1.2, weight 400.
- Overview title: 17 on a phone and 20 from 820 px, line 1.2, weight 400.

Reading columns stop at 640 px, about 70 characters.

### Other tokens

| Kind | CSS name | Values |
|---|---|---|
| Spacing | `--space-<n>` | 0, 2, 4, 8, 12, 16, 20, 24, 32, 40, 48 px. 2 is only for optical detail |
| Corners | `--radius-<purpose>` | row 0, small 4, field 8, card 12, menu 12, sheet 16 (top corners), pill 9999px |
| Elevation | `--elevation-<role>` | flat none; menu `0 8px 24px`; sheet `0 -8px 24px`. Shadow colour rgba(0,0,0,0.5) dark, rgba(15,20,25,0.12) light. Surface tone first, one shadow per raised role. The drawer keeps its transparent scrim |
| Motion | `--duration-<role>`, `--easing-standard` | feedback 110ms, menu 150ms, sheet 240ms (sheets and the drawer); easing cubic-bezier(0.2, 0, 0.38, 0.9). Reduced motion sets every duration to 0ms and stops the loading pulse |
| Targets | `--size-target-<role>` | touch 44, pointer 40, compact 32, min 24 px |
| Breakpoint | `--breakpoint-split`, `--breakpoint-sideways-phone` | 820px: two panes from here; `(pointer: coarse) and (hover: none) and (max-height: 500px)` stays one column |

The sideways-phone condition and Largest reading text at 1.5 times normal carry over from Classic (9 December).

Sources: Apple's text styles and touch targets, Material 3's shape scale, colour roles and elevation, IBM Carbon's spacing grid and motion, WCAG 2.2 for contrast, target size and text spacing.

### Allowed raw values

A short reviewed list, allowed only in `src/platform/reader` and in the user-scale code: PDF geometry, progress widths, safe-area insets, Pencil strokes and user-chosen text scale (chat's five sizes from 13.5 to 20 px are user-chosen scale).

## 4. Components

Built in this order and approved in Storybook before any screen uses them. A new component needs a reason no existing one covers.

Group 1, the basics:
- **Button.** One typed set of variants: primary, secondary, quiet, danger.
- **IconButton.** An icon with a visible or accessible name and a 44 px touch target.
- **TextField.** A field with a label and a field-edge border.
- **Chip.** A small pill; with an × when it can be removed.
- **Focus ring.** One ring for every focusable thing.
- **AnchoredMenu.** A dropdown at its button.
- **Sheet.** The phone's choice and form sheet.
- **Disclosure.** A section that folds, such as Ten questions.
- **UndoToast.** The message with Undo.
- **Loading, empty and error states.** Each takes its page's shape.

Group 2, the paper and its lists:
- **SortMenu.** Best, Latest, Recently added.
- **FiltersPanel.** Interest, Venue and Year with counts.
- **InterestPicker.** Daily's one-line picker.
- **SavePicker.** Reading list, your lists and + New list.
- **PaperPost.** Takeaway, title, authors, media, ActionRow.
- **DirectoryRow.** A row that opens a list or group.
- **PaperSection.** A section of the Overview.
- **ActionRow.** Pass, Save, Mark read.
- **ViewSwitch.** Overview | Paper.
- **SplitView.** The two panes from 820 px.
- **PaperMedia.** The main figure or video.

Group 3, built at the start of its own window:
- **PaperReader.** The PDF, highlights and Pencil ink.
- **ReaderPanel.** Chat and Notes tabs with one close button.
- **ReaderToolbar.** The reader's controls.
- **AnnotationCard.** A highlight's card.
- **CitationChip.** A chat citation with its section name.
- **NotePill.** A citation inside notes.
- **ChatComposer.** The ask field and send.

Each story covers the states that apply: long text, light and dark, touch and pointer, locked notes, loading, failure, pending save and enlarged text.

## 5. Enforcement

| Rule | Source | Check |
|---|---|---|
| No raw colour, size, spacing, radius, shadow or duration outside `src/tokens` | design doc 6.5 rule 2 | Stylelint; `tests/rules/lint-rules.test.ts` proves each kind fails |
| No `var()` fallback with a raw value | design doc 6.5 rule 2 | Stylelint; rules test fixture |
| No `!important` | design doc 6.6 | Stylelint; rules test fixture |
| No CSS file outside `src/ui` | design doc 6.6 | `scripts/check-css-location.mjs`; rules test fixture |
| No inline presentational style outside the allowed list | design doc 6.6 | ESLint; rules test fixture |
| Every token value is on the scale | design doc 6.3 | `tests/tokens/scale.test.ts` |
| Text 4.5:1, edges and focus 3:1, in both themes, selected rows composited | WCAG 2.2, design doc 6.3 | `tests/tokens/contrast.test.ts` |
| Every colour role has a dark and a light value | design doc 6.2 | `tests/tokens/contrast.test.ts` |
| Screens compose components and never style | design doc 6.5 rule 1 | no CSS outside `src/ui`, no inline style, import boundaries |
| Every component state has a story, an axe check and an approved screenshot | design doc 6.5 rule 3 | Storybook test runner in CI, from window 2 |
| One paper flow on every surface at 390, 820 and 1440 px | design doc 6.8 item 10 | Playwright walk, from the first screen window |
| Screens at 390, 820, 1180 and 1440 px, phone sideways, 819 against 820, light and dark, largest text, reduced motion | design doc 6.6 | Playwright screenshots, from the first screen window |
| One component per role; replaced code deleted | design doc 6.5 rule 4 | review |
| Product rules 1 to 12 | section 1 | review against mockups Dhruv picked; no new UI without a mockup he has seen |

## 6. Calls for Dhruv to check

These are Claude's, made while writing this file. Each can change on his word.

1. Light theme values. The spec gives dark values only. Light uses the values classic's Daily uses today, with two changes: the accent is darkened from #008cff to #0b6bb0 so blue text passes 4.5:1 on white, and field edges get their own #7d8b96, since classic's light line colour (#eff3f4) is too faint to mark a field.
2. Danger and success colours. Dark keeps classic's #f4877f and #81c995; light uses #b3261e and #137333.
3. Running text line height. Section 6.3 lists feed text at 15/22, but posts no longer carry running text (section 2, item 1). Running text uses the prose line height, 1.6, everywhere.
4. Weight-400 titles. The mockups put the paper title in weight 400 under the takeaway. They are component tokens of PaperPost and the Overview, not new roles.
5. Caption weight and caption-2. Chips and badges in the mockups are 600, so caption is 600, and an 11 px caption-2 role covers badge counts.
