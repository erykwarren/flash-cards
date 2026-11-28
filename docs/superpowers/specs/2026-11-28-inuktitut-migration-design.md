# Inuktitut sheet migration (project 2)

Project 2 of 4 in the Inuktitut data rework. Project 1 (structured sheet format)
shipped; see `2026-11-28-structured-sheet-design.md`. Project 3 (Claude workflows:
PDF extraction, enrichment, quality checks, exercises) and project 4 (in-app error
reports) come later.

## Intent

Move the user's Inuktitut spreadsheet (ID `1VZC9ttEqna25hTRLg813qV9Xir6G4o7D8hfr-I8XguY`,
17 tabs, ~215 rows, all with columns Français | Inuktitut | Syllabaire | Notes |
Audio, one tab with an extra Glose) into one main tab in the structured format,
**without losing any review history**. The user then authors new words in that
one tab instead of choosing among 17.

## Goals

- A new tab **"Cartes"** holding every current card, columns in this order:
  `Français | Inuktitut | #Type | De | Glose | Carte | #Leçon | #Thème | Syllabaire | Audio | Notes`.
- Every (Français, Inuktitut) pair of the old tabs appears in "Cartes" with
  **identical text**, so every card keeps its ID and history: after the next
  sync the app reports 0 created, 0 archived.
- Metadata filled where it is safe (it never touches card IDs): `#Thème`,
  `#Type`, `#Leçon`, `De`, `Glose`.
- The user reviews a preview before anything is written to the sheet.

## Non-goals

- Editing question/answer text (typos, splitting variant cells such as
  *alla / allaq*): that creates new cards and drops history. Suspects are only
  listed for project 3.
- Filling `Carte`: grouping rows removes their individual cards (and history).
  Left empty; the user groups later, deliberately.
- New vocabulary from the PDFs, syllabics or audio lookup: project 3.
- Deleting the 17 old tabs: the user does it when satisfied.

## Anti-goals

- Any card created or archived by the migration.
- A half-written sheet: the old tabs stop producing cards the moment a tab with
  `#Type` exists, so "Cartes" must be complete when it appears.

## Approaches

1. **Claude writes the tab through the Google Sheets connector after the user
   approves a local preview (chosen).** Lets Claude check the invariant before
   writing and verify the result after.
2. Claude produces a CSV the user imports. Rejected: import pitfalls (header,
   column shifts, encoding) and no easy end-to-end check.
3. A reusable migration script in the repo. Rejected: one-time operation; the
   reusable part (PDF extraction) belongs to project 3.

A draft tab inside the spreadsheet is ruled out: without `#Type` the app would
treat it as an 18th card tab; with `#Type` it would immediately hide the 17 old
tabs.

## Decisions

### Decided with the user

- `#Thème` = the old tab name(s), unchanged (one dimension; "Verbes" and
  "Animaux" both stay themes). A pair present in several tabs becomes one row
  with themes joined by `; `.
- Approach 1 above.

### Claude's calls (stated in the preview, correctable by the user)

- **Duplicates:** pairs are matched the way the app merges them
  (case-insensitive question + answer). Extras of merged rows: first non-empty
  value per column; any conflict is listed in the preview.
- **`#Type`:** `forme` for a row identified as a form of another row in the
  sheet; `phrase` for a sentence or multi-word expression; `mot` otherwise.
  Morphemes (`-git`, `-li`, `-ngnguaq`) stay `mot`.
- **`De` + `Glose` for forms**, only where the base row exists in the sheet and
  the relation is clear from the data or the course PDFs, e.g. *ukua* ← *una*
  (`ABS.DP`), *tungngasugitsi* ← *tungngasugit*, *takugitsi* ← *takugit*.
  Verb forms use the same two-token format (e.g. `IMP.2S`, `IMP.2P`,
  `IMP.2D`). Existing glosses move into `Glose`: the Glose column of
  "Objets & vêtements" and *qatsit*'s `ABS.P` from Notes (removed from Notes).
- **`#Leçon`:** the first course unit (1–4, PDFs in `inuktitut/`) whose text
  contains the row's Inuktitut word; empty when not found (e.g. vocabulary from
  Tusaalanga, proper names not in the units).
- **Column values copied as-is** otherwise (Syllabaire, Audio, Notes).

### Verification

- Before writing: the multiset of normalized pairs (trim + lowercase, as in
  `generateCardId`) of "Cartes" equals that of the 17 old tabs after merging.
- After writing: fetch the live spreadsheet through the app's own
  `SheetsService.fetchSpreadsheet` (headless browser) and confirm the card
  IDs equal those computed from the old tabs, and that the old tabs are
  ignored.

## Preview

A local HTML page (not published) listing every row of "Cartes", with
highlighted: merged duplicates, inferred families (`De`/`Glose`), lesson
attributions with the PDF section that justified them, and a "à nettoyer
(projet 3)" list. The user approves it, or asks for changes, before the write.

## Left to the builder

- How the preview is laid out; how rows are ordered in "Cartes" (suggested: by
  old tab order, then original row order).
- The tooling used to build the table and run the checks (scratch scripts, not
  committed).

## Outcome (2026-11-28)

- Tab "Cartes" (sheetId 2000) written at index 0: 232 rows, cell-for-cell identical
  to the approved preview. Written with a `#`-less header first (legacy-safe), the
  `#` added last after the cell check.
- Verified through the app's own `SheetsService.fetchSpreadsheet` on the live sheet:
  232 cards, 0 created, 0 archived (same IDs as the 17 old tabs), dimensions
  `Type`, `Leçon`, `Thème`; the old tabs are now ignored by the app.
- Types: 176 `mot`, 52 `phrase` (19 with components), 4 `forme`
  (imperatives of *takugit*, *qaigit*, *tungngasugit*). Lessons: 1: 55, 2: 38,
  3: 48, 4: 28, none: 63.
- 29 rows flagged for project 3 cleanup (variants in one cell, notes inside the
  answer, stray spaces). The 17 old tabs remain as backup until the user deletes them.
