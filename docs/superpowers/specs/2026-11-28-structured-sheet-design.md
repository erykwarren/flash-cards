# Structured sheet format: facets, forms and paradigm cards

Project 1 of 4 in the Inuktitut data rework. The others, designed separately:
(2) migrate the Inuktitut spreadsheet to this format, (3) Claude workflows
(extract vocabulary from unit PDFs, fill drafts, quality checks, find audio,
generate exercises), (4) in-app error reporting.

## Intent

The Inuktitut spreadsheet has outgrown "one tab per topic, one row per card".
The user follows a course (INALCO INUA116a, Nunavik dialect) taught by units,
and the hard part is **authoring**: knowing where and how to enter things.
Typical case: demonstratives *una / taanna / inna* are taught in the singular
in unit 2, and their dual-plural forms *ukua / taakkua / ikkua* in unit 4.
Today there is no place for "a new form of an existing word". The course also
teaches noun + demonstrative + qualifier sentences (*taanna qimmiq qakurtaq*,
"ce chien-là est blanc") that the user wants to drill by typing the Inuktitut.

Claude will become a main author of the data (projects 2–3), so the format
must be easy for a person to enter quickly **and** regular enough for Claude
to check and enrich.

The user keeps Google Sheets as the source and editor. The Spanish deck
(one tab: Français, Español, Ejemplo) must keep working unchanged.

## Goals

- One main tab instead of 17: topics become a column, not tabs.
- **Facets:** any column whose header starts with `#` is a filter dimension
  (`#Thème`, `#Leçon`, `#Type`, and any future one, without code changes).
- **Forms:** a row can be a form of another row's word (`De` column), with a
  structured gloss (`Glose`, e.g. `ABS.DP`).
- **Form rows** stay ordinary translation cards (ceux-ci → *ukua*) and show,
  on the answer side, which form of which word they are plus the table of
  all known forms of that word.
- **Grouped cards:** forms learned as a block (*una / ukua*;
  *kina / kinakkuuk / kinakkut*) can be merged into one card via a `Carte`
  column.
- Phrases show their components.
- A row with only columns A and B (a draft) is a valid, studyable card.

## Non-goals

- Migrating the Inuktitut sheet (project 2), any Claude workflow (project 3),
  error reporting (project 4).
- Generating forms or sentences in the app. All Inuktitut text comes from the
  sheet; the app never applies morphology rules.
- A `Règles` (rules) tab is planned for project 3; here it only needs to be
  ignored (see Import).

## Anti-goals

- Breaking the Spanish deck or any existing sheet without the new columns.
- Losing review history on cards whose question and answer text don't change.
- A rules or reports tab turning into flashcards.

## Approaches

1. **Extend header-typed columns (chosen).** `CardExtras` (`js/extras.js`)
   already types columns C+ by header name. New headers (`#…`, `De`,
   `Carte`, reuse of `Glose`) are recognized the same way. Sheets without
   them behave exactly as today, with no special mode.
2. A second parser / "v2 deck" toggle in Settings. Rejected: duplicates the
   import path for no gain; header detection already tells the formats apart.
3. Leaving the Sheets model (repo JSON files or a hosted database).
   Discussed and rejected by the user: they keep the spreadsheet.

For forms, a "whole paradigm on one card" approach was considered and
rejected: Inuktitut has 8 cases × 3 numbers, which won't fit on a card. The
chosen split is **test one row (or a small chosen group), display the
whole known table**.

## Sheet format

Main tab, example:

| Français | Inuktitut | #Type | De | Glose | Carte | #Leçon | #Thème | Syllabaire | Audio | Notes |
|---|---|---|---|---|---|---|---|---|---|---|
| celui-ci | una | mot | | ABS.S | abs | 2 | Démonstratifs | ᐅᓇ | … | |
| ceux-ci | ukua | forme | una | ABS.DP | abs | 4 | Démonstratifs | ᐅᑯᐊ | | |
| chien | qimmiq | mot | | | | 3 | Animaux | ᕿᒻᒥᖅ | | |
| chiens | qimmiit | forme | qimmiq | ABS.P | | 4 | Animaux | | | /it |
| blanc | qakurtaq | mot | | | | 3 | Adjectifs | | | |
| ce chien-là est blanc | taanna qimmiq qakurtaq | phrase | taanna + qimmiq + qakurtaq | | | 4 | | | | |
| vie | inuusiq | | | | | | | | | |

The last row is a draft: only A and B filled.

### Column meanings

- **A / B**: question / answer, as today.
- **`#Name`**: a facet. The dimension's display name is the header without
  `#`. Cell values are split on `;` and trimmed; empty = unclassified.
- **`#Type`**: also a facet, plus three values with display meaning:
  `mot`, `forme`, `phrase`. Other values only filter. Empty = `mot`.
- **`De`**: for `forme`, the base word, i.e. the exact column-B text of
  another row in the same deck. For `phrase`, components joined by `+`, each
  matched the same way. Unmatched references are shown as plain text (no
  error in the app; Claude's quality pass reports them).
- **`Glose`**: already a known extra kind. For forms it is `CASE.NUMBER`
  in upper case, dot-separated, e.g. `ABS.S`, `ABS.D`, `ABS.P`, `ABS.DP`
  (dual-plural, used by demonstratives). Initial case list: `ABS`; more are
  added as the course reaches them (ERG, etc.). A gloss that doesn't parse as
  two tokens is displayed as-is and the form gets no table.
- **`Carte`**: optional group key. Rows of the same family (base word and
  its forms) with the same `Carte` value become one card (see Cards).
  Empty = the row is its own card.
- Other columns (Syllabaire, Audio, Notes, Exemple, Image, unknown headers):
  unchanged extras.

Header matching for `De`, `Carte`, `#…` uses `CardExtras.normalizeHeader`
(case and accents ignored).

## Import

- `CardExtras` gains kinds for facets (`#` prefix), `De` and `Carte`. These
  are card metadata, not displayed extras. Each card gets
  `facets: { [dimensionName]: string[] }`, plus `type`, `of` (De), `group`
  (Carte) and keeps `extras` as today.
- **Card tabs:** if at least one tab of the spreadsheet has a `#Type` column,
  only tabs with a `#Type` column produce cards. Otherwise every tab does
  (today's behavior).
- **Categories:** if no card tab has any `#` column, the tab-based category
  stays exactly as today and appears in the picker as the dimension
  "Catégorie". If `#` columns exist, tabs are not a dimension.
- Merging of identical (question, answer) across tabs keeps working;
  facet values are unioned.
- The new headers must count as a typed header (`_isTypedHeader` /
  `isHeaderRow` in `js/sheets.js`), otherwise a header like
  "Français | Inuktitut | #Type" would lose its column labels.

## Cards

The app turns rows into cards in a step after parsing (so `syncCards` stores
finished cards):

- **`mot` and `phrase` rows** → one card each, as today. Card ID unchanged:
  `generateCardId(deckId, question, answer)`.
- **`forme` row without `Carte`** → an ordinary translation card
  (ceux-ci → *ukua*), same ID rule as today, so history survives migration.
  Its answer side adds "ABS.DP de *una* (celui-ci)" and the paradigm table.
  Both directions work as for any card. (User's choice. A "produce form X
  of the base word" drill was considered and deferred; it may come later as
  Claude-generated exercise rows, project 3.)
- **Rows sharing a `Carte` value within the same family** → one grouped card.
  The family is the base word: a `forme` row's family is its `De`; a row with
  empty `De` (the base itself) is its own family. So the base joins its
  forms' group by having the same `Carte` value (e.g. *una* with
  `Carte = abs` and empty `De`, *ukua* with `De = una`, `Carte = abs`).
  Rows in a group get no individual card.
  - Forward: question lists each row's French and gloss
    ("celui-ci · ABS.S / ceux-ci · ABS.DP"); the base word is not shown.
    Answer lists the forms in the same order.
  - Reverse: question lists the forms; answer lists French + gloss.
  - Type mode: one input per row (forms forward, French in reverse), each
    checked with `TextMatch.check`. The card counts as correct only if every
    input is correct.
  - Card ID: `generateCardId(deckId, base + '|group', carte)`, so adding a
    form to the group later (e.g. at a new unit) keeps the card's history.
- **Facets of a grouped card** = union of its rows' facets. Filtering by
  Leçon 2 shows the whole group if any of its rows matches.
- **`De` matching** (my call): compare against the whole column-B cell after
  `TextMatch.searchKey`-style canonicalization (case, accents ignored). If
  several rows match, prefer the one whose `#Type` is `mot` (or empty), then
  the first in sheet order. A `De` pointing at a `forme` row is not chained:
  the target is treated as the base anyway. Ambiguities are not errors in the
  app; Claude's quality pass (project 3) reports them.
- **Paradigm table** (answer side of any form card, grouped card, and of a
  `mot` card that has forms): all rows of the family, rows = case, columns =
  number, in a fixed order (S, D, DP, P; cases in order of first appearance).
  The form(s) being tested are highlighted. Only forms in the sheet are shown.
- **Phrase cards**: the answer side lists the components with their French
  (from the matched rows), e.g. `taanna (celui-là) + qimmiq (chien) +
  qakurtaq (blanc)`.

## Session picker

- One row of chips per dimension present in the deck, in column order,
  each with "Tous/Toutes" selected by default (same dim/tick behavior as
  today's category list).
- Within a dimension, selected values are OR'd; across dimensions, AND'd.
  "Tous" in a dimension includes unclassified cards.
- The picker shows the matching card count (as today).
- Persisted per deck: `lastFilters: { [dimension]: string[] | null }`
  replaces `lastCategories`. Existing `lastCategories` is read once as the
  "Catégorie" dimension.
- A dimension with a single value is not shown.
- `session.start` and `Scheduler.pickNextCard` take `filters` instead of
  `categories`; `CardStorage.getByDeckAndCategories` becomes a filter-based
  lookup. "Revoir les ratés" (`cardIds`) is unaffected.

## Compatibility

- Spanish sheet (no `#`, `De`, `Carte`): identical cards, IDs, picker (no
  filter rows since there is one tab).
- Current 17-tab Inuktitut sheet: unchanged until project 2 migrates it.
- Existing review events keep matching: `mot`/`phrase` IDs are unchanged.
- Deck-level stats stay unsplit by facet, as today with categories.

## Left to the builder

- Data shape for facets and how `syncCards` compares them for "changed".
- Exact rendering and styling of the paradigm table and phrase components,
  within the existing card layout (`css/custom.css` faces share one grid cell).
- How look-alike pairs (`js/pairs.js`) treat form and grouped cards (simplest:
  only `mot` cards take part).
- Coverage in `/verify.html`: facet parsing, card-tab detection, form/group
  card building and IDs, filter logic, Spanish-format regression.
- Updating `CLAUDE.md` to describe the new format.
