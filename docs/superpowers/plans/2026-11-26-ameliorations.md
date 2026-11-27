# Améliorations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the 9 pieces of the design (session counter + summary, search, back/undo, think time, direction, "à revoir", look-alike pairs, typed answers, mnemonics).

**Architecture:** Pure logic goes in new globals tested by `verify.html`: `TextMatch` (`js/text.js`: normalization, Damerau distance, answer variants, checking, diff) and `Pairs` (`js/pairs.js`: neighbor detection). Storage/scheduler gain a `direction` dimension and `thinkMs` modulation. The session store is refactored around an *item* (1 or 2 cards), a per-item grade map, and a history stack for back/regrade.

**Tech Stack:** Alpine.js 3 + Tailwind CDN, localStorage, no build.

**Spec:** `docs/superpowers/specs/2026-11-26-ameliorations-design.md`

## Global Constraints

- Script order: `version.js → storage.js → extras.js → text.js → scheduler.js → pairs.js → sheets.js → sync.js → app.js` (verify.html: same minus sync/app, plus verify.js).
- Missing `direction` = `'forward'`; missing `thinkMs` = no speed modulation.
- 600 ms flip timeout stays coupled to the CSS transition.
- Defaults: `fastThresholdSec: 3`, `slowThresholdSec: 10`, `fastBonus: 1.3`, `slowPenalty: 0.7`, `ignoreAccents: true`, `groupSimilar: true`; "à revoir" threshold R < 0.7; pair min length 4.

## Review Focus

1. Old review events (no `direction`/`thinkMs`) must keep their stability — test in Task 2.
2. Regrading a card twice, or regrading from history after the card resurfaced, must leave exactly one event per answer — test in Task 4.
3. Pair partner that is new after the new-card cap, or pending in retryQueue → card shown alone — test in Task 6 (`Pairs.pickPartner`).
4. Typed answer with only one variant of a multi-line cell, hyphens, accents, parentheses → correct — tests in Task 1 with real Sheet rows.
5. "Revoir les ratés" with a single card that's missed repeatedly must keep showing it, not dead-end — logic in Task 3, checked manually.

---

### Task 1: TextMatch module

**Files:** Create `js/text.js`; modify `verify.html`, `index.html` (script tags), `js/verify.js`.

**Produces:**
- `TextMatch.fold(s, {accents=true}) -> string` lowercase, œ→oe, æ→ae, accents stripped if `accents`.
- `TextMatch.searchKey(s) -> string` fold + remove hyphens + collapse spaces (for search).
- `TextMatch.variants(expected) -> string[]` split on newline, `;`, `,`, ` ou `, ` / `.
- `TextMatch.forms(variant) -> string[]` paren groups optional (≤3 groups), glued `a/b` token alternation (≤16 forms).
- `TextMatch.canon(s, {accents}) -> string` fold, strip leading French article (le, la, les, l', un, une, des), drop every non-letter/digit.
- `TextMatch.check(typed, expected, {accents}) -> {correct, closest}` closest = display variant nearest by distance.
- `TextMatch.distance(a, b) -> number` optimal-string-alignment Damerau.
- `TextMatch.diff(typed, target) -> [{t, kind:'same'|'extra'|'missing'}]` LCS char diff, case-insensitive.

Tests (exact cases): `uigui ou uiguiq (littéralement ‘un oui-oui’)\nuiguimiuq…` accepts `uiguiq`, `uiguimiuq`; `nani(i) ?` accepts `nani`, `nanii`; `qimmiq (< qingmiq)` accepts `qimmiq`; `ijauti-ik` accepts `ijautiik`; `-li` accepts `li`; `Il/elle va` accepts `elle va`, `il va`; `homme / mâle ` accepts `male`; `la ou les familles` accepts `familles`; `béluga` with accents=false rejects `beluga`; `aivuq` rejects `aiviq`; distance(`ivvit`,`iviit`)=1, (`abcd`,`abdc`)=1, (`aivuq`,`aiviq`)=1.

### Task 2: Direction + think time in storage/scheduler

**Files:** `js/storage.js`, `js/scheduler.js`, `js/verify.js`.

**Produces:**
- `ReviewStorage.create({..., thinkMs, direction})`, `ReviewStorage.update(id, patch)`, `ReviewStorage.delete(id)`.
- `ReviewStorage.getCardStats(cardId, direction='forward')` → adds `avgThinkMs`, `lastThinkMs`, `fastStreak` (consecutive latest corrects with thinkMs ≤ fast threshold).
- `ReviewStorage.getAll()` caches the parsed array keyed on the raw string.
- `Scheduler.successFactor(review, settings) -> number`; `calculateStability` uses it.
- `Scheduler.pickNextCard(deckId, {direction, cardIds, excludeCardIds, ...})`.
- `Scheduler.dueCounts(deckId, direction) -> {due, new}` (R < 0.7).
- `MnemonicStorage.get(card) / set(card, text)`, key `deckId|canon(question)` (+`|canon(answer)` when question duplicated in deck); key `flashcards_mnemonics`.

Tests: legacy events (no fields) give same S as before; reverse events don't affect forward stats; thinkMs 2000 correct → S = 1×2×1.3; 15000 → 1×max(1, 2×0.7)=1.4; mnemonic roundtrip and empty-deletes.

### Task 3: Session refactor — items, counter, summary, review-missed, direction, mode picker

**Files:** `js/app.js`, `index.html`, `css/custom.css`.

- `session.start(deckId, {categories, direction, inputMode, cardIds})`.
- Item = `{cards: Card[], grades: {id: bool}, reviewIds: {id: string}, typed: {id: string}, results: {id: {correct, closest}}}`.
- Counter bar `✓ n · ✗ n · p %`; `end()` → `app.summary = {...}` and view `'summary'`.
- Picker modal always opens; adds direction and input-mode toggles; saved as `deck.lastDirection`, `deck.lastInputMode`.
- Faces via `CardExtras.faces(card, direction)`.
- Review-missed session: pool = cardIds not yet correct; ends when empty.

### Task 4: Back / regrade

History stack of finished items; `back()`, `forward()`, `regrade(cardId, correct)` updates the event in place, the counters, retryQueue and missed list. Keys ← / →.

### Task 5: Search, stats per direction, think time display, à revoir on home, settings

### Task 6: Pairs

`Pairs.key(card)`, `Pairs.neighbors(cards) -> Map<id, id[]>`, `Pairs.pickPartner(card, neighborsMap, {isEligible, rOf}) -> card|null`. Tests: ivvit/iviit paired; `ai/au` not; real-sheet list `ivvili?`/`ivvilu` paired.

### Task 7: Typed answers

Input(s) on the question face, Enter submits, auto-grade, diff, "J'avais raison"/"En fait, non" via `regrade`, Enter/Suivant advances. Shortcuts disabled while input focused.

### Task 8: Mnemonic UI, CLAUDE.md, final review, merge
