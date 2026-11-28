# Structured Sheet Format Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a spreadsheet declare filter dimensions (`#…` columns), word families (`De`, `Glose`) and grouped cards (`Carte`), while sheets without those columns behave exactly as today.

**Architecture:** Header-typed columns are extended in `CardExtras` with metadata kinds. A new pure module `js/families.js` turns parsed rows into finished card data (facets, family info, paradigm tables, grouped cards) before `syncCards` stores them. Tab categories are generalized into *facets* (`card.facets: {dimension: string[]}`); the picker, session and scheduler filter by facets.

**Tech Stack:** Plain browser JS globals (no modules, no build), Alpine.js, Tailwind CDN, localStorage. Tests are assertions in `js/verify.js`, run by opening `/verify.html`.

**Spec:** `docs/superpowers/specs/2026-11-28-structured-sheet-design.md`

## Global Constraints

- No build step, no dependencies, no ES modules: each file attaches globals to `window`.
- New script `js/families.js` loads after `js/text.js` and before `js/sheets.js`, in both `index.html` (with `?v=dev`) and `verify.html`.
- UI copy is French.
- Facet header = header starting with `#`; dimension name = header without `#`, trimmed. Cell values split on `;`, trimmed, empties dropped.
- `#Type` known values: `mot`, `forme`, `phrase`; empty = `mot`. Other values only filter.
- Gloss = `CASE.NUMBER` upper-case, dot-separated (e.g. `ABS.S`, `ABS.DP`). Number column order: `S`, `D`, `DP`, `P`. Cases in order of first appearance.
- Card IDs: unchanged `generateCardId(deckId, question, answer)` for every non-grouped card; grouped card = `generateCardId(deckId, base + '|group', carte)`.
- A spreadsheet without `#`, `De`, `Carte` columns must produce exactly today's cards and IDs.
- Run verification: `./update-version.sh && python -m http.server 8000`, open `http://localhost:8000/verify.html`; passing = summary line `N passed, 0 failed`.

## Review Focus

1. Spanish-format sheet (3 columns, header `Français | Español | Ejemplo`) — same cards, same IDs, no filter rows in picker. Pinned in Task 2 and Task 4.
2. Header row `Français | Inuktitut | #Type` with no known extra kinds — must still be recognized as a header (not a card, labels kept). Pinned in Task 1.
3. `De` pointing at a word that doesn't exist, or at two homographs — card still builds, plain-text fallback, `mot` row preferred. Pinned in Task 2.
4. Existing users with saved `lastCategories` (tab gids) and cards stored with `categories` but no `facets` (offline, before first sync) — picker must not show zero cards. Pinned in Task 3 and Task 4.
5. A group whose `Carte` rows span several lessons, filtered by one lesson — the whole group card appears. Pinned in Task 2.

---

### Task 1: Recognize metadata columns

**Files:**
- Modify: `js/extras.js` (`KINDS`, `columnKinds`, `fromRow`; add `metaFromRow`)
- Modify: `js/sheets.js` (`_isTypedHeader`, `isHeaderRow`, `parseCsv`)
- Test: `js/verify.js`

**Interfaces:**
- Produces:
  - Column descriptors gain kinds `facet` (`{kind:'facet', label:<dimension name>}`), `of` (header `De`), `group` (header `Carte`). Aliases: `of`: `de`; `group`: `carte`. Facet detection: raw header starts with `#`.
  - `CardExtras.fromRow` skips `facet`/`of`/`group` columns (they are not displayed extras).
  - `CardExtras.metaFromRow(row, columns) -> { facets: {[dim]: string[]}, type: string, of: string, group: string }` — `type` is the first value of the `Type` facet lower-cased, or `'mot'` when empty; `of`/`group` trimmed strings (`''` when absent).
  - `CardExtras.splitValues(cell: string) -> string[]` (split on `;`).
  - `SheetsService.parseCsv(text)` rows become `{question, answer, extras, facets, type, of, group}`.
  - `SheetsService.hasTypeColumn(text) -> boolean` (true when the header row has a `#Type` column) — used by Task 2.

- [ ] **Step 1: Write the failing tests** (group `'metadata columns'`)
  - `parseCsv('Français,Inuktitut,#Type,De,Glose,Carte,#Leçon,#Thème\nceux-ci,ukua,forme,una,ABS.DP,abs,4,Démonstratifs; Pronoms\n')` → one row; `facets` deep-equals `{Type:['forme'], 'Leçon':['4'], 'Thème':['Démonstratifs','Pronoms']}`; `type === 'forme'`; `of === 'una'`; `group === 'abs'`; `extras` has exactly one entry `{kind:'gloss', value:'ABS.DP'}`.
  - `parseCsv('Français,Inuktitut,#Type\nvie,inuusiq,\n')` → header recognized (1 row, `question === 'vie'`), `type === 'mot'`.
  - `parseCsv('Français,Inuktitut,#Leçon\nchien,qimmiq,3\n')` → 1 row (no-keyword header with only a facet still counts as header).
  - `hasTypeColumn` true for the first CSV, false for `'Français,Español,Ejemplo\nmesurer,medir,¿Cuánto?\n'`.
  - Spanish regression: that Spanish CSV → 1 row, `facets` deep-equals `{}`, `type === 'mot'`, extras `[{kind:'example', label:'Ejemplo', value:'¿Cuánto?'}]`.

- [ ] **Step 2: Run verify.html — new assertions FAIL**

- [ ] **Step 3: Implement** in `js/extras.js` and `js/sheets.js`. In `_isTypedHeader` and `isHeaderRow`, any C+ cell starting with `#` or naming `de`/`carte` counts as a typed header (A/B keyword rule unchanged).

- [ ] **Step 4: Run verify.html — all PASS, 0 failed**

- [ ] **Step 5: Commit** `git commit -m "Recognize facet, De and Carte columns"`

---

### Task 2: Build family-aware cards (`js/families.js`)

**Files:**
- Create: `js/families.js`
- Modify: `index.html`, `verify.html` (script tag), `js/sheets.js` (`fetchSpreadsheet`)
- Test: `js/verify.js`

**Interfaces:**
- Consumes: Task 1 row shape.
- Produces:
  - `Families.parseGloss(gloss: string) -> {kase: string, number: string} | null` (exactly two non-empty dot tokens).
  - `Families.matchKey(text: string) -> string` — `TextMatch.searchKey` of the whole cell.
  - `Families.buildCards(rows: Row[]) -> CardData[]` where each `CardData` is
    `{ question, answer, extras, facets, type, family?, components?, items?, idKey?, paradigm? }`:
    - `family: { base: string, baseMeaning: string, gloss: string|null }` on rows whose `De` resolves (type `forme`), base = matched row's column B text.
    - `components: [{ text: string, meaning: string|null }]` on `phrase` rows (`De` split on `+`, trimmed); `meaning` = matched row's column A, null when unmatched.
    - `paradigm: { cases: string[], numbers: string[], cells: {[kase]: {[number]: string}}, highlight: string[] }` on every card of a family (base `mot` card included) that has at least one parseable gloss; `highlight` = `"KASE.NUMBER"` strings of the row(s) this card tests.
    - Grouped card (rows of one family sharing `group`): `items: [{question, answer, gloss, syllabic}]` in sheet order; `question`/`answer` = items joined with `' / '`; `idKey: {question: base + '|group', answer: group}`; `facets` = per-dimension union; `type: 'forme'`; `extras: []`; grouped rows produce no individual card.
  - Resolution rules (spec "De matching"): candidates = rows with equal `matchKey(answer)`; prefer `type === 'mot'`, else first in order; a target that is itself a `forme` is used as-is (no chaining). Family of a row with empty `De` = itself.
  - `SheetsService.fetchSpreadsheet` result `cards` = `Families.buildCards(mergedRows)`; `tabs` unchanged; new field `dimensions: string[]` (facet names in column order across card tabs).

- [ ] **Step 1: Write the failing tests** (group `'families'`), using rows built inline:
  - `parseGloss('ABS.DP')` → `{kase:'ABS', number:'DP'}`; `parseGloss('terminaison')` → null; `parseGloss('ABS.')` → null.
  - Rows `una (mot, ABS.S)`, `ukua (forme, De una, ABS.DP)`, `taanna (mot)`: `ukua` card has `family.base === 'una'`, `family.baseMeaning === 'celui-ci'`; `una` and `ukua` cards both have `paradigm.cells.ABS` deep-equal `{S:'una', DP:'ukua'}`, `paradigm.numbers` = `['S','DP']`; `ukua.paradigm.highlight` = `['ABS.DP']`; `taanna` card has no `paradigm`.
  - Same rows with `Carte = abs` on `una` and `ukua`, `una` row `#Leçon 2`, `ukua` row `#Leçon 4`: output has 2 cards (group + taanna); group `items.map(i=>i.answer)` = `['una','ukua']`, `idKey` = `{question:'una|group', answer:'abs'}`, `facets['Leçon']` sorted = `['2','4']`, `question === 'celui-ci / ceux-ci'`.
  - Phrase `taanna qimmiq qakurtaq` with `De = taanna + qimmiq + nope`: `components` = `[{text:'taanna', meaning:'celui-là'}, {text:'qimmiq', meaning:'chien'}, {text:'nope', meaning:null}]`.
  - Homographs: two rows answering `una`, the first `#Type phrase`, the second `mot` meaning `celui-ci`; a form with `De = Una` resolves to `baseMeaning === 'celui-ci'` (case-insensitive, `mot` preferred).
  - Unresolved `De = qimmik`: card still built, no `family`, no throw.
  - Spanish rows (no meta): `buildCards` output deep-equals input `{question, answer, extras, facets:{}, type:'mot'}` per row, no extra keys.

- [ ] **Step 2: Run verify.html — new assertions FAIL**

- [ ] **Step 3: Implement `js/families.js`**, add the script tags, and change `fetchSpreadsheet`:
  - Card tabs: if any tab's CSV `hasTypeColumn`, skip tabs without it (spec "Import").
  - If no card tab has any facet column, set each row's `facets = { 'Catégorie': [tab name] }` (union on merge) and `dimensions = ['Catégorie']`; otherwise tabs add nothing.
  - Merging identical (question, answer) across tabs unions `facets` per dimension (replaces the `categories` push).

- [ ] **Step 4: Run verify.html — all PASS, 0 failed.** Update the existing `'categories'` group (verify.js ~462–510) to the new shape: `loup.facets['Catégorie']` sorted = both tab names; keep its "move between tabs keeps history" assertion.

- [ ] **Step 5: Commit** `git commit -m "Build family, phrase and grouped cards from sheet rows"`

---

### Task 3: Store and filter by facets

**Files:**
- Modify: `js/storage.js` (`CardStorage.create`, `syncCards`, replace `getByDeckAndCategories`)
- Modify: `js/sync.js` (store `dimensions`; legacy single-CSV path)
- Modify: `js/scheduler.js` (`pickNextCard`, `dueCounts` if it filters)
- Test: `js/verify.js`

**Interfaces:**
- Consumes: Task 2 `CardData`, `dimensions`.
- Produces:
  - Stored card keeps every `CardData` field except `idKey`; `categories` is no longer written.
  - `syncCards`: ID from `data.idKey || data` (question/answer); "changed" = `JSON.stringify` of `{extras, facets, type, family, components, items, paradigm}` differs (facet arrays sorted before compare).
  - `CardStorage.facetsOf(card, deck) -> {[dim]: string[]}`: `card.facets` if present; else, for legacy cards with `categories` (gids), `{ 'Catégorie': names }` via `deck.tabs`.
  - `CardStorage.getByDeckAndFilters(deckId, filters) -> Card[]` where `filters: {[dim]: string[]} | null`; a dimension that is absent or `null` = no restriction; OR within a dimension, AND across.
  - `CardStorage.dimensionValues(deckId) -> [{ name, values: [{value, count}] }]` in `deck.dimensions` order (fallback: order of first appearance), values in first-appearance order, dimensions with fewer than 2 values omitted.
  - `DeckStorage` deck gains `dimensions: string[]` (written by `SyncService.syncDeck`).
  - `Scheduler.pickNextCard(deckId, { filters, ... })` replaces `opts.categories`.

- [ ] **Step 1: Write the failing tests** (group `'facets'`)
  - syncCards of `[a: {Leçon:['2']}, b: {Leçon:['4'], Thème:['Animaux']}, c: {}]`: `getByDeckAndFilters(d, null).length === 3`; `{Leçon:['2','4']}` → 2; `{Leçon:['4'], Thème:['Animaux']}` → 1; `{Thème:null}` → 3.
  - `dimensionValues` with `deck.dimensions = ['Thème','Leçon']` → names `['Leçon']` only (Thème has 1 value) — then add a second Thème value → `['Thème','Leçon']`.
  - Grouped card synced twice, second time with a third item: same id, `items.length === 3`, review events written between syncs still returned by `ReviewStorage.getCardStats(id)`.
  - Legacy: a stored card `{categories:['7']}` without `facets`, deck `tabs:[{gid:'7', name:'Animaux'}]` → `getByDeckAndFilters(d, {'Catégorie':['Animaux']}).length === 1`.
  - `Scheduler.pickNextCard(d, {filters:{Leçon:['2']}})` returns card `a` (only candidate).

- [ ] **Step 2: Run verify.html — new assertions FAIL**

- [ ] **Step 3: Implement**; `node sim.js` must still run (adapt it if it calls `getByDeckAndCategories`).

- [ ] **Step 4: Run verify.html — all PASS, 0 failed; `node sim.js` prints its coverage report without error**

- [ ] **Step 5: Commit** `git commit -m "Store facets and filter cards by dimension"`

---

### Task 4: Multi-dimension session picker

**Files:**
- Modify: `js/app.js` (`getDeckCategories` → removed, `startStudy`, toggle/count/confirm methods, `session.start`, `_pickNext` and anything passing `categories`)
- Modify: `index.html` (picker markup ~1073–1150)

**Interfaces:**
- Consumes: Task 3 `dimensionValues`, `getByDeckAndFilters`, `pickNextCard({filters})`.
- Produces:
  - `picker.dims: [{ name, values: [{value, count}], all: boolean, selected: string[] }]`.
  - `togglePickerAll(dimName)`, `togglePickerValue(dimName, value)` — same behavior as today's toggles, per dimension (ticking a value while "Tous" is on switches to just that value).
  - `pickerFilters() -> {[dim]: string[]} | null` (null when every dim is `all`); `pickerCanStart()` false if any non-`all` dim has nothing selected; `pickerCardCount()` uses `getByDeckAndFilters`.
  - Deck field `lastFilters: {[dim]: string[] | null}` replaces `lastCategories`. When `lastFilters` is absent and `lastCategories` (gids) exists, read it once as `{'Catégorie': names via deck.tabs}`.
  - `session.start(deckId, { filters, direction, inputMode, cardIds })`; `session.filters` replaces `session.categories` everywhere (including summary/"Revoir les ratés" data).

- [ ] **Step 1: Implement** the store changes and the markup: one block per `picker.dims` entry, title = dimension name, "Tous" chip + one chip per value with its count, reusing today's category list styling (dim the values while "Tous" is on). The block is hidden when `picker.dims` is empty.

- [ ] **Step 2: Manual check in the browser** (`python -m http.server 8000`):
  - Spanish deck: picker shows direction and mode only.
  - A test sheet (or a local CSV deck) with `#Leçon` 2/4 and `#Thème` → two chip rows; choosing Leçon 4 + Thème X shows the right count and the session only shows those cards; reopening the picker restores the choice.
  - Current 17-tab Inuktitut deck: "Catégorie" row with its tabs, preselected from the old `lastCategories`.

- [ ] **Step 3: Run verify.html — 0 failed** (no regressions)

- [ ] **Step 4: Commit** `git commit -m "Session picker: one filter row per dimension"`

---

### Task 5: Card faces for forms, phrases and groups

**Files:**
- Modify: `js/extras.js` (`faces`)
- Modify: `js/app.js` (`expectedFor`, `submitTyped`, `typedEnter`)
- Modify: `index.html` (card face template ~314–420), `css/custom.css` (table styling if needed)
- Test: `js/verify.js`

**Interfaces:**
- Consumes: stored card fields from Task 2/3.
- Produces:
  - `CardExtras.faces(card, direction)` faces gain: `formOf: {base, baseMeaning, gloss} | null` (answer side, from `card.family`), `paradigm` (answer side), `components` (answer side), `lines: [{text, gloss}] | null` (both sides, grouped cards only). Forward: front = items' `question` with `gloss`, back = items' `answer` (no gloss). Reverse: front = items' `answer` (no gloss), back = items' `question` with `gloss`.
  - `session.expectedFor(card) -> string | string[]` (array for grouped cards: items' answers forward, items' questions reverse).
  - Grouped type mode: `item.typed[card.id]` is an array (one string per item); `item.results[card.id] = { correct: boolean, parts: Result[] }`, `correct` only if every part is correct; one `_record` per card.

- [ ] **Step 1: Write the failing tests** (group `'faces'`)
  - `faces(ukuaCard,'forward').back.formOf` deep-equals `{base:'una', baseMeaning:'celui-ci', gloss:'ABS.DP'}`; `front.formOf` is null.
  - Grouped card forward: `front.lines.map(l=>l.text)` = `['celui-ci','ceux-ci']`, `front.lines[1].gloss === 'ABS.DP'`, `back.lines.map(l=>l.text)` = `['una','ukua']`; reverse: `front.lines` texts = `['una','ukua']`.
  - Plain Spanish card: `formOf`, `paradigm`, `components`, `lines` all null/absent on both faces.

- [ ] **Step 2: Run verify.html — new assertions FAIL**

- [ ] **Step 3: Implement** faces, the typed-answer changes, and the template:
  - Form line under the answer: `ABS.DP de una (celui-ci)`.
  - Paradigm table: rows = `cases`, columns = `numbers`, cells from `cells`, highlighted cells from `highlight`; empty cell when missing.
  - Phrase: `taanna (celui-là) + qimmiq (chien) + …`, unmatched component shown without parentheses.
  - Grouped: one line per item; in type mode one input per item (Enter moves to the next empty input, then submits), each with its own diff after checking.

- [ ] **Step 4: Run verify.html — 0 failed; manual check** in the browser with a grouped card in flip and type mode, both directions, and a card with a paradigm table on a narrow (< `sm`) window.

- [ ] **Step 5: Commit** `git commit -m "Show form, paradigm, phrase and grouped cards"`

---

### Task 6: Look-alike pairs and docs

**Files:**
- Modify: `js/pairs.js` (`neighbors`), `js/app.js` call site if needed
- Modify: `CLAUDE.md`
- Test: `js/verify.js`

**Interfaces:**
- Consumes: stored cards.
- Produces: `Pairs.neighbors(cards)` ignores cards with `items` (grouped) and cards whose `type` is set and not `'mot'`.

- [ ] **Step 1: Failing test** in group `'Pairs'`: a grouped card `{id:'g', answer:'ivvilu', items:[…]}` and a `{id:'p', type:'phrase', answer:'ivvilo'}` next to `mk('a','ivvili?')` → `map.has('g') === false`, `map.has('p') === false`.
- [ ] **Step 2: Run verify.html — FAIL**
- [ ] **Step 3: Implement**, then update `CLAUDE.md`: Sheets import section (facets, `#Type`, `De`, `Glose` format, `Carte`, card-tab rule, `Catégorie` fallback), Data model (facets replace categories, grouped card ID), Session picker (dimensions, `lastFilters`), script load order with `families.js`.
- [ ] **Step 4: Run verify.html — 0 failed**
- [ ] **Step 5: Commit** `git commit -m "Pairs skip grouped/phrase cards; document structured format"`
