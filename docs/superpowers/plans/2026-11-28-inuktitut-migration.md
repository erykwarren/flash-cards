# Inuktitut Sheet Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a complete "Cartes" tab in the structured format to the Inuktitut spreadsheet, keeping every card's ID, after the user approves a preview.

**Architecture:** Scratch Node scripts (never committed) download the 17 tabs as CSV, merge them into rows, apply a hand-reviewed annotation file (type, family, gloss, lesson), check the ID invariant and render a preview. After approval, Claude writes the tab through the Google Sheets connector in one values write, then verifies the live sheet with the app's own parser in headless Chrome.

**Tech Stack:** Node (v25, no deps), `pdftotext`, headless Google Chrome, Google Sheets MCP connector (`get_spreadsheet`, `update_spreadsheet`, `update_values`).

**Spec:** `docs/superpowers/specs/2026-11-28-inuktitut-migration-design.md`

## Global Constraints

- Spreadsheet ID: `1VZC9ttEqna25hTRLg813qV9Xir6G4o7D8hfr-I8XguY`. Old tab gids: `0 1678687186 120418977 661888825 2025498927 728292401 265788175 1001 1002 1003 1004 1005 1006 1007 1008 1009 1010`.
- New tab title: `Cartes`. Header row, exactly: `Français | Inuktitut | #Type | De | Glose | Carte | #Leçon | #Thème | Syllabaire | Audio | Notes`.
- Columns A and B are copied byte-for-byte from the source cells. Never edit them.
- `Carte` stays empty on every row.
- Pair normalization for every check: `question.trim().toLowerCase()` + `answer.trim().toLowerCase()` (same as `generateCardId` in `js/storage.js` and the merge key in `js/sheets.js`).
- Workspace for all scratch files: `<scratchpad>/migration/` (session scratchpad). Nothing from it is committed. Course PDFs are read from `inuktitut/` (untracked; do not commit or move them).
- No write to the spreadsheet before the user approves the preview (Task 3 gate).
- Never delete or modify the 17 old tabs.

## Review Focus

1. The tab appears with only a header before rows are written → the app would ignore the 17 old tabs and archive every card on the next sync. Pinned in Task 4: create the tab empty (no header), then write header + all rows in one `update_values` call.
2. A pair whose text differs only by surrounding spaces or case between two old tabs → merged, not duplicated; the write uses the first occurrence's exact text. Pinned in Task 1 (invariant check).
3. Cells with embedded newlines or commas (e.g. the "francophone" row) → survive CSV parsing and the Sheets write unchanged. Pinned in Task 1 and Task 4 verification.
4. `#Leçon` false positives from short words (e.g. *aa*, *ai*, *una* inside other words) → whole-word matching only, and every attribution shows its evidence line in the preview. Pinned in Task 2.
5. The tab "Objets & vêtements" has a 6th column `Glose`; *qatsit* has `ABS.P` in Notes → both end up in `Glose`, Notes cleared for qatsit only. Pinned in Task 1.

---

### Task 1: Build merged rows and the invariant check

**Files (scratch):**
- Create: `<scratchpad>/migration/download.sh` — fetches each gid as `csv/<gid>.csv` from `https://docs.google.com/spreadsheets/d/<ID>/export?format=csv&gid=<gid>`, and the tab names via `get_spreadsheet` (or `htmlview`) into `tabs.json` (`[{gid, name}]` in sheet order).
- Create: `<scratchpad>/migration/build.mjs`

**Interfaces:**
- Produces `rows.json`: `[{ question, answer, themes: string[], syllabaire, audio, notes, glose, sources: [{gid, row}] , conflicts: string[] }]`, in old-tab order then source row order, one entry per normalized pair.
- Produces `pairs-old.json`: sorted array of normalized pairs from the old tabs (after dropping the header row of each tab and rows with empty A or B, as `parseCsv` does).
- `build.mjs` reuses the app's CSV logic by loading `js/sheets.js`/`js/extras.js` in a `vm` context with stub `window`, so parsing matches the app exactly.

- [ ] **Step 1:** Write `download.sh`, run it; expect 17 CSV files and `tabs.json` with 17 entries.
- [ ] **Step 2:** Write `build.mjs` producing `rows.json` and `pairs-old.json`. Merge rule: themes = tab names in order of appearance; for Syllabaire/Audio/Notes/Glose the first non-empty value wins and any differing non-empty value is pushed to `conflicts`. Glose source: the `Glose` column (tab 1008) or, for the *qatsit* row only, Notes `ABS.P` (moved; Notes emptied).
- [ ] **Step 3: Invariant check** in `build.mjs`: the normalized pairs of `rows.json` equal `pairs-old.json` as sets, and `rows.json` has no duplicate normalized pair. Print `INVARIANT OK <n> pairs` or exit non-zero listing differences.
- [ ] **Step 4:** Run `node build.mjs`; expected `INVARIANT OK` and n ≈ 215 (report the exact n and the number of merged duplicates).

---

### Task 2: Annotations (type, family, gloss, lesson)

**Files (scratch):**
- Create: `<scratchpad>/migration/units/unit-{1..4}.txt` via `pdftotext -layout "inuktitut/INUA110a - Unité N.pdf"`.
- Create: `<scratchpad>/migration/lessons.mjs` → `lessons.json`: `{ [normalizedAnswer]: { unit, evidence } }`.
- Create: `<scratchpad>/migration/annotations.json` (hand-written by the implementer after reading the rows and PDFs): `{ [normalizedPair]: { type?: 'mot'|'forme'|'phrase', de?: string, glose?: string, lecon?: string, why: string } }`.

**Interfaces:**
- `lessons.mjs`: for each row, candidate words = column B split on `/`, `,`, ` ou `, `;`, newline, with parenthesized text, `?`/`!`/`.`, and leading/trailing `-` stripped; a candidate matches a unit when it appears as a whole word (case-insensitive) in that unit's text; `unit` = lowest matching unit; `evidence` = the matching line trimmed to 120 chars. Candidates shorter than 3 letters never match.
- `annotations.json` overrides `lessons.json` when it sets `lecon` (including `""` to clear a false positive).

- [ ] **Step 1:** Extract the four unit texts; run `lessons.mjs`; print the count of rows with a lesson per unit.
- [ ] **Step 2:** Read every row and the unit texts; write `annotations.json`:
  - `type: 'phrase'` for sentences / multi-word expressions (e.g. *kina una?*, *suna una inuttitut?*, *Julie uvunga*, number + noun rows); default (absent) = `mot`.
  - `type: 'forme'` + `de` (exact column-B text of the base row) + `glose` only when the base row exists and the relation is stated by the data or the PDFs. Expected at least: *ukua*/*taakkua*/*ikkua* if present ← *una*/*taanna*/*inna* (`ABS.DP`); *takugitsi* ← *takugit* (`IMP.2P`, base `IMP.2S`); *qaigitsi* ← *qaigit*; *tungngasugitsi* (`IMP.2P`) and *tungngasugittik* (`IMP.2D`) ← *tungngasugit* (`IMP.2S`). When a form is listed, give its base row the base gloss too.
  - Review every `lessons.json` hit for short or ambiguous words and clear false positives.
- [ ] **Step 3:** Validation script (in `build.mjs` or separate): every `de` matches exactly one row's column B (case-insensitive); every `glose` is two dot-separated upper-case tokens; every key in `annotations.json` exists in `rows.json`. Print `ANNOTATIONS OK`.

---

### Task 3: Preview and user approval (gate)

**Files (scratch):**
- Create: `<scratchpad>/migration/final.json` — final rows in header order (`Français, Inuktitut, #Type, De, Glose, Carte, #Leçon, #Thème, Syllabaire, Audio, Notes`), `#Type` always written (`mot` when no annotation), `#Thème` = themes joined by `; `, `Carte` empty.
- Create: `<scratchpad>/migration/preview.html` — one table of all rows; row highlights: merged (several sources), conflicts, forms (`De` set), lesson with its evidence as a tooltip/second line; a section "À nettoyer (projet 3)" listing rows whose column B holds several variants (`/`, ` ou `, `,`, newline, parentheses with alternatives) or other suspected issues; summary counts at top (rows, merged, per type, per lesson, empty lesson).

- [ ] **Step 1:** Generate `final.json` and `preview.html`; re-run the invariant check on `final.json`.
- [ ] **Step 2:** Open the preview for the user (`open <path>`), summarize the counts and the decisions to check, and **stop until the user approves** or requests changes (changes go back to `annotations.json`, then repeat Step 1).

---

### Task 4: Write the "Cartes" tab

**Interfaces:** Google Sheets connector. Load with ToolSearch `select:mcp__claude_ai_Google_Sheets__update_spreadsheet,mcp__claude_ai_Google_Sheets__update_values,mcp__claude_ai_Google_Sheets__get_spreadsheet,mcp__claude_ai_Google_Sheets__get_values`.

- [ ] **Step 1:** `get_spreadsheet` (fields `sheets.properties`): confirm no tab named `Cartes` exists and the 17 old tabs are present.
- [ ] **Step 2:** `update_spreadsheet` with one `addSheet` request: title `Cartes`, index 0, frozen row 1, column count ≥ 11, row count ≥ rows + 10. The tab is empty (an empty tab yields no cards and no `#Type`, so the app's behavior is unchanged at this point).
- [ ] **Step 3:** One `update_values` call writing header + all rows to `Cartes!A1`, `valueInputOption: RAW` (so `-git`, `1 un`, `?` and URLs stay literal text).
- [ ] **Step 4:** `get_values` on `Cartes!A1:K` and compare cell-by-cell with `final.json`; expected identical. If not, report and stop (do not retry blindly).

---

### Task 5: Verify with the app's own parser

**Files (scratch):**
- Create: `<scratchpad>/migration/check.html` served from the repo root (copy into the repo root under an untracked name such as `.check-migration.html` only for the duration of the check, then delete it), loading `js/storage.js`, `js/extras.js`, `js/text.js`, `js/families.js`, `js/sheets.js`, running `SheetsService.fetchSpreadsheet(<ID>)` on the live sheet, computing `generateCardId('check', q, a)` (or `idKey`) for each card, and printing them as JSON in a `<pre id=out>`.
- Create: `<scratchpad>/migration/ids-old.json` from `pairs-old.json` with the same `generateCardId('check', …)` (computed in Node with `crypto.subtle`, same normalization).

- [ ] **Step 1:** Run the page in headless Chrome (`--headless=new --virtual-time-budget=20000 --dump-dom`, local `python3 -m http.server`), extract the IDs.
- [ ] **Step 2:** Expected: the live ID set equals `ids-old.json` exactly (0 created, 0 archived); `dimensions` = `['Type', 'Leçon', 'Thème']` in that order; no card comes from an old tab. Print `MIGRATION VERIFIED` or the differences. Remove the temporary check file from the repo root and stop the server.
- [ ] **Step 3:** Report to the user: verified counts, that the 17 old tabs are kept (ignored by the app now) and can be deleted when they're ready, and the "À nettoyer" list for project 3. Append a short "Outcome" section to the spec doc (counts, date) and commit it on branch `migration-inuktitut`.
