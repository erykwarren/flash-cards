# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

A static, no-build browser flashcard app backed by public Google Sheets (CSV export), using spaced repetition. Deployed to GitHub Pages from `main` via `.github/workflows/deploy.yml`. Runtime stack: Alpine.js + Tailwind (both via CDN), `localStorage`. No OAuth, no credentials.

## Commands

There is no package manager, build step, or linter. Development is: edit → refresh browser.

- Local dev: `./update-version.sh && python -m http.server 8000` then open http://localhost:8000. `update-version.sh` generates `version.js` (git-ignored; also generated in CI). Without it `window.APP_VERSION` is just `undefined` — not fatal, but version stamps in logs will read `dev`.
- Picker simulation: `node sim.js` — headless Node script that simulates 200 answers (95% success rate) against a 146-card deck and reports unique-card coverage and pick distribution. Useful for verifying picker/session changes don't regress to cycling a small subset.
- Deploy: push to `main`. The Actions workflow regenerates `version.js` with the short SHA and uploads the whole repo as the Pages artifact.

## Architecture

Single-page app. `index.html` loads scripts in this fixed order: `version.js` → `storage.js` → `extras.js` → `text.js` → `scheduler.js` → `pairs.js` → `sheets.js` → `sync.js` → `app.js`. Each module attaches globals to `window`; there are no ES modules or imports. Alpine stores (`app`, `session`, `stats`, `settings`) are defined in `app.js` on the `alpine:init` event.

### Data model (all in localStorage)

Keys live under `flashcards_*` (see `STORAGE_KEYS` in `storage.js`). Five collections: `DeckStorage`, `CardStorage`, `ReviewStorage`, `SettingsStorage`, `MnemonicStorage`.

- **Card IDs are deterministic**: `generateCardId(deckId, question, answer)` is a SHA-256 hash of the normalized triple (first 16 hex chars). This is load-bearing for sync: editing a question or answer in the source spreadsheet creates a *new* card and archives the old one, which preserves review history on unchanged cards and drops it on edits. `CardStorage.syncCards` walks existing cards, unarchives/updates those still present, and archives any missing from the sheet.
- Deleting a deck archives its cards rather than deleting them.
- `ReviewEvent`s are append-only, with one exception: changing a grade during a session (back/undo, "J'avais raison") rewrites that event's `outcome` in place via `ReviewStorage.update`. Card/deck stats are computed on demand from the full event log. `ReviewStorage.getAll` caches the parsed log keyed on the raw localStorage string (plus a per-card index), so tests that write `flashcards_reviews` directly still see fresh data.
- Events carry `direction` (`'forward'` = A→B, `'reverse'` = B→A; missing = forward) and `thinkMs` (time from question shown to flip, or to first keystroke in type mode; missing on older events). Each direction is a separate memory: `getCardStats(cardId, direction)`.
- `SettingsStorage.get()` merges stored settings over `DEFAULT_SETTINGS`, so new settings get defaults for existing users.
- Mnemonics (`MnemonicStorage`) are personal and local only — never written to the sheet, since sheets can be shared. Keyed by `deckId|canon(question)` (plus `|canon(answer)` when two active cards of the deck share a question) so they survive answer edits.

### Sheets import

Decks are user-configured in the Settings view by pasting a Google Sheets URL. The sheet must be shared as "Anyone with the link → Viewer." A deck covers the **whole spreadsheet**: every tab is a *category*. `SheetsService.fetchSpreadsheet` first discovers the tabs by fetching the public `/htmlview` page and parsing its `items.push({name, …, gid})` entries (`parseTabList`; CORS-allowed, no auth), then fetches each tab via `export?format=csv&gid={gid}` and merges the cards. A word present in several tabs becomes one card whose `categories` array lists every tab gid. If tab discovery fails it falls back to the deck's cached `tabs`; if any non-empty tab fails, the whole fetch fails so a sync never archives cards from partial data. Columns: A = question, B = answer; C and later are optional *extras* typed by their header (`CardExtras` in `js/extras.js`): Syllabaire (syllabics, shown large under the answer), Glose, Audio (URL, 🔊 button with an "open link" fallback), Example, Notes, Image (URL); any other non-empty header becomes labeled text. Cards store them as `extras: [{kind, label, value}]` (legacy cards with only `example` are read via `CardExtras.forCard` until the next sync rewrites them). Without a header row, column C is the example and later columns are ignored; an unrecognized C header still means example. A header row is auto-detected per tab via `isHeaderRow`: substring keyword match on A/B (note that `'a'`/`'q'` are keywords, so a headerless tab whose first word contains "a" loses that row — kept for backward compatibility), or any C+ cell exactly naming an extra kind. Empty rows are skipped. On every app load, `app.js` init runs `SyncService.syncDeck` (→ `fetchSpreadsheet → syncCards`) for every configured deck in parallel; failed fetches leave the cached `localStorage` copy in place.

Card IDs do not include the tab, so moving a word between tabs keeps its history; `syncCards` just updates `categories`. Decks store `tabs: [{gid, name}]` (refreshed each sync) and `lastCategories` (last picker choice; `null` = all).

`SheetsService.parseSheetUrl(url)` extracts `{ spreadsheetId, gid }` from pasted URLs; `gid` defaults to `'0'` when absent. Non-Sheets URLs or bare IDs return `null`. The gid is stored but no longer limits what gets imported.

### Session picker

"Start Study Session" calls `app.startStudy(deckId)`, which always opens a modal: direction (Normal A→B / Inversé B→A), answer mode (Retourner / Taper), and — when the deck has more than one non-empty category — the category list, preselected from `deck.lastCategories`. Choices persist per deck (`lastDirection`, `lastInputMode`). "Toutes les catégories" selects everything and dims the individual tabs; ticking a dimmed tab switches to just that tab. `confirmPicker` calls `session.start(deckId, { categories, direction, inputMode })`; the session and `Scheduler.pickNextCard(deckId, { categories, direction })` restrict to `CardStorage.getByDeckAndCategories`. Deck-level stats are not split by category.

In reverse, `CardExtras.faces(card, direction)` moves syllabics, gloss and audio (which describe column B) to the question side; notes, example, images and other columns stay on the answer side.

### Scheduler

`Scheduler.calculateStability` folds a card's review events into a stability value `S` (days), multiplying by `Scheduler.successFactor(review)` on correct and `failureMultiplier` on incorrect, clamped to `minStability`. `successFactor` is `successMultiplier`, times `fastBonus` when `thinkMs ≤ fastThresholdSec`, or times `slowPenalty` (floored at 1) when `thinkMs ≥ slowThresholdSec`. `Scheduler.calculateRetrievability(S, lastReviewedAt, now)` returns `R = exp(−t/S)` — the predicted recall probability. `Scheduler.pickNextCard(deckId, opts)` picks the next card via weighted-random sampling over all eligible cards, with weight `(1 − R)^α`; this keeps the top-priority position stochastic (random session start) while still heavily favoring low-R cards. Card state is not persisted — stability is recomputed from the append-only `ReviewEvent` log on each `getCardStats` call, keeping the log as the single source of truth.

Algorithm parameters (`successMultiplier`, `failureMultiplier`, `initialStability`, `pickerAlpha`, think-time thresholds/factors) are user-tunable in the Settings view. `Scheduler.dueCounts(deckId, direction)` feeds the home "À revoir" line (reviewed cards with R < 0.7, plus never-seen cards). A browser-based verification harness lives at `/verify.html` (loads `js/verify.js`); it runs assertions covering stability folding, retrievability, `getCardStats` integration, weighted sampling, `pickNextCard`, CSV parsing, URL parsing, `syncCards` round-trips, typed-answer checking (`TextMatch`, with cases from the real sheet), direction/think-time stats, mnemonics, and look-alike pairs.

### Text matching and look-alike pairs

`TextMatch` (`js/text.js`) is pure: `searchKey` (stats-page search: case/accents/hyphens ignored), `check(typed, expected, {accents})` (typed answers: one variant is enough — variants split on newline, `;`, `,`, ` ou `, ` / `; parentheses optional with their content; glued `il/elle` alternation; leading French articles, hyphens, punctuation ignored), `distance` (OSA Damerau), `diff` (char diff shown after a wrong typed answer).

`Pairs` (`js/pairs.js`): cards whose column-B key (first variant, parentheses dropped, ≥ 4 letters) is at distance 1 are look-alikes (e.g. ivvili?/ivvilu). `session.start` computes `Pairs.neighbors` over the whole deck; when the picked card has one, the eligible neighbor with the lowest R joins it (not pending in `retryQueue`, not just answered, not pushing past `newCardsPerSession`). Off via the `groupSimilar` setting, and never in review-missed sessions.

### Session state machine

The session shows one *item* at a time: `{ cards: [1 or 2], grades, reviewIds, typed, results, shownAt, flippedAt, firstKeyAt }`. Each card of an item is graded separately. `Alpine.store('session')` has three states: `question` → (tap, or typed answer submitted) → `answer` → (all cards graded in flip mode; "Suivant" in type mode) → `flipping` → (600 ms timeout) → `question` with the next item. The 600 ms matches the CSS flip animation duration; changing one requires changing the other. The two faces share one CSS grid cell (`.card` in `css/custom.css`), so a card is as tall as its taller face. There is no fixed aspect ratio, which keeps long answers from overflowing. Pairs stack vertically below the `sm` breakpoint. Theme colors are defined twice and must stay in sync: in the Tailwind config in `index.html` and in `:root` in `css/custom.css`. The UI copy is all French. Deploys bust caches: `index.html` references assets with `?v=dev`, which CI rewrites to the commit SHA, and `checkForUpdate` in `app.js` reloads the page when the live `version.js` differs (never mid-session). In type mode, `submitTyped` grades automatically; "J'avais raison"/"En fait, non" call `regrade`.

Finished items go to `history` (last 50). `back()`/`forward()` (← / →) move `viewIndex` through them; grading a past item calls `regrade`, which rewrites the event and adjusts counters, `retryQueue` and the missed list. `end()` builds `app.summary` and shows the `summary` view (Bilan) unless nothing was answered. "Revoir les ratés" starts `session.start(deckId, { cardIds })`: it picks only among cards not yet answered correctly and ends when none remain. All session keys go through `session.onKey`, which ignores keystrokes typed into inputs/textareas.

Sessions are unbounded: there is no pre-built queue. After each answer, `session._pickNext` consults a session-local `retryQueue` (cards answered incorrectly, scheduled to reappear after 5–15 answers) before falling back to `Scheduler.pickNextCard`. The session ends only when the user clicks "End Session" or presses ESC — or when the deck is effectively empty (e.g., a one-card deck with the just-answered card excluded). The `newCardsPerSession` cap is enforced by excluding never-reviewed cards from the picker once the cap is reached, and relaxed once every reviewed card has already been seen this session (tracked via `seenCardIds`) so the picker doesn't dead-end cycling the same small set.
