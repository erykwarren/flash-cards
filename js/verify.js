// Minimal in-browser assertion runner. No framework — intentional.
(function () {
  const out = document.getElementById('results');
  let passed = 0, failed = 0;

  function render(kind, text) {
    const pre = document.createElement('pre');
    pre.className = kind;
    pre.textContent = text;
    out.appendChild(pre);
    (kind === 'fail' ? console.error : console.log)(text);
  }

  function group(name) {
    const div = document.createElement('div');
    div.className = 'group';
    div.textContent = name;
    out.appendChild(div);
    console.log(`\n=== ${name} ===`);
  }

  function approx(actual, expected, epsilon = 1e-6) {
    return Math.abs(actual - expected) <= epsilon;
  }

  function assert(label, condition, detail) {
    if (condition) {
      passed++;
      render('pass', `  PASS  ${label}`);
    } else {
      failed++;
      render('fail', `  FAIL  ${label}${detail ? ' — ' + detail : ''}`);
    }
  }

  function assertEqual(label, actual, expected) {
    assert(label, actual === expected, `expected ${expected}, got ${actual}`);
  }

  function assertApprox(label, actual, expected, epsilon) {
    assert(label, approx(actual, expected, epsilon), `expected ~${expected}, got ${actual}`);
  }

  window.VERIFY = { group, assert, assertEqual, assertApprox };

  // Test cases get appended below by later tasks. Runner awaits async test fns.
  window.addEventListener('load', async () => {
    for (const fn of (window.TESTS || [])) {
      try {
        await fn();
      } catch (err) {
        failed++;
        render('fail', `  FAIL  test threw — ${err && err.message}`);
      }
    }
    const summary = document.createElement('h2');
    summary.textContent = `${passed} passed, ${failed} failed`;
    summary.className = failed === 0 ? 'pass' : 'fail';
    out.appendChild(summary);
  });

  window.TESTS = [];
})();

// ---- calculateStability ----
window.TESTS.push(function () {
  VERIFY.group('calculateStability');
  const settings = { successMultiplier: 2.0, failureMultiplier: 0.5, initialStability: 1.0, minStability: 0.5 };

  const mkReview = (outcome, t) => ({ outcome, answeredAt: new Date(t).toISOString() });

  // Five consecutive corrects: 1 -> 2 -> 4 -> 8 -> 16 -> 32
  const fiveCorrects = [1, 2, 3, 4, 5].map(day => mkReview('correct', day * 86400000));
  VERIFY.assertApprox('five corrects → S = 32', Scheduler.calculateStability(fiveCorrects, settings), 32);

  // Two corrects then one incorrect: 1 -> 2 -> 4 -> 2
  const twoCorrectsOneFail = [
    mkReview('correct', 86400000),
    mkReview('correct', 2 * 86400000),
    mkReview('incorrect', 3 * 86400000)
  ];
  VERIFY.assertApprox('correct, correct, incorrect → S = 2', Scheduler.calculateStability(twoCorrectsOneFail, settings), 2);

  // Empty history → S₀
  VERIFY.assertApprox('no reviews → S = S₀ (1.0)', Scheduler.calculateStability([], settings), 1.0);

  // Floor clamp: three incorrects starting from 1.0 would be 0.5, 0.25, 0.125 — clamps to 0.5
  const threeFails = [1, 2, 3].map(day => mkReview('incorrect', day * 86400000));
  VERIFY.assertApprox('three incorrects clamp at S_min = 0.5', Scheduler.calculateStability(threeFails, settings), 0.5);

  // Unsorted input must be sorted by answeredAt before folding
  const unsorted = [
    mkReview('incorrect', 3 * 86400000), // applied last: 4 * 0.5 = 2
    mkReview('correct', 86400000),       // applied first: 1 * 2 = 2
    mkReview('correct', 2 * 86400000),   // applied second: 2 * 2 = 4
  ];
  VERIFY.assertApprox('unsorted events sort by answeredAt', Scheduler.calculateStability(unsorted, settings), 2);
});

// ---- calculateRetrievability ----
window.TESTS.push(function () {
  VERIFY.group('calculateRetrievability');
  const now = Date.now();
  const day = 86400000;

  // Just reviewed: t=0 → R=1
  VERIFY.assertApprox('t=0 → R=1',
    Scheduler.calculateRetrievability(5, now, now), 1.0);

  // t = S → R = 1/e ≈ 0.3679
  VERIFY.assertApprox('t=S → R≈0.368',
    Scheduler.calculateRetrievability(5, now - 5 * day, now), Math.exp(-1), 1e-6);

  // t = 3S → R = e^-3 ≈ 0.0498
  VERIFY.assertApprox('t=3S → R≈0.050',
    Scheduler.calculateRetrievability(5, now - 15 * day, now), Math.exp(-3), 1e-6);

  // Never-reviewed (lastReviewedAt null) → 0 (treat as maximally forgotten for ranking)
  VERIFY.assertApprox('null lastReviewedAt → R=0',
    Scheduler.calculateRetrievability(1, null, now), 0);
});

// ---- _weightedSample ----
window.TESTS.push(function () {
  VERIFY.group('_weightedSample');

  // Deterministic: one item with non-zero weight is always picked.
  const one = Scheduler._weightedSample(
    [{ v: 'a' }, { v: 'b' }, { v: 'c' }],
    [0, 1, 0]
  );
  VERIFY.assertEqual('single non-zero weight is picked', one.v, 'b');

  // All-zero weights returns null.
  const none = Scheduler._weightedSample([{ v: 'a' }], [0]);
  VERIFY.assertEqual('all-zero weights returns null', none, null);

  // Empty input returns null.
  VERIFY.assertEqual('empty input returns null', Scheduler._weightedSample([], []), null);

  // Distribution: over 10,000 trials with weights [1, 3], item B should be picked
  // roughly 75% of the time (± 3%).
  let bCount = 0;
  for (let i = 0; i < 10000; i++) {
    const pick = Scheduler._weightedSample([{ v: 'a' }, { v: 'b' }], [1, 3]);
    if (pick.v === 'b') bCount++;
  }
  const ratio = bCount / 10000;
  VERIFY.assert('weight [1,3] picks B ~75% of the time',
    ratio > 0.72 && ratio < 0.78,
    `got ${ratio.toFixed(3)}`);
});

// ---- pickNextCard ----
window.TESTS.push(function () {
  VERIFY.group('pickNextCard');

  const originalSettings = localStorage.getItem('flashcards_settings');
  const originalReviews = localStorage.getItem('flashcards_reviews');
  const originalCards = localStorage.getItem('flashcards_cards');

  try {
    SettingsStorage.update({ pickerAlpha: 1.0, newCardsPerSession: 0 });
    const deckId = '__verify_pick__';
    const day = 86400000;
    const now = Date.now();

    // Three cards:
    //   c_due: reviewed 20 days ago, one correct → R ≈ 0 (very due)
    //   c_fresh: reviewed 1 hour ago, one correct → R ≈ 1 (not due)
    //   c_new: never reviewed → R = 0 (maximally due)
    const cards = [
      { id: 'c_due', deckId, question: 'due', answer: 'due', isArchived: false, createdAt: new Date().toISOString() },
      { id: 'c_fresh', deckId, question: 'fresh', answer: 'fresh', isArchived: false, createdAt: new Date().toISOString() },
      { id: 'c_new', deckId, question: 'new', answer: 'new', isArchived: false, createdAt: new Date().toISOString() }
    ];
    localStorage.setItem('flashcards_cards', JSON.stringify(cards));

    const reviews = [
      { id: 'rv1', cardId: 'c_due', deckId, startedAt: new Date(now - 20 * day).toISOString(),
        answeredAt: new Date(now - 20 * day).toISOString(), durationMs: 1000, outcome: 'correct' },
      { id: 'rv2', cardId: 'c_fresh', deckId, startedAt: new Date(now - 3600000).toISOString(),
        answeredAt: new Date(now - 3600000).toISOString(), durationMs: 1000, outcome: 'correct' }
    ];
    localStorage.setItem('flashcards_reviews', JSON.stringify(reviews));

    // Distribution check: over 2000 picks, c_fresh should appear rarely (< 5%),
    // and c_due + c_new should dominate.
    const counts = { c_due: 0, c_fresh: 0, c_new: 0 };
    for (let i = 0; i < 2000; i++) {
      const card = Scheduler.pickNextCard(deckId, {});
      counts[card.id]++;
    }
    VERIFY.assert('c_fresh picked rarely (< 5%)',
      counts.c_fresh < 100,
      `got ${counts.c_fresh}/2000`);
    VERIFY.assert('c_due + c_new dominate (> 95%)',
      counts.c_due + counts.c_new > 1900,
      `got ${counts.c_due + counts.c_new}/2000`);

    // Random start: two separate picks don't always return the same card.
    const picks = new Set();
    for (let i = 0; i < 50; i++) picks.add(Scheduler.pickNextCard(deckId, {}).id);
    VERIFY.assert('first pick varies across runs', picks.size >= 2, `got ${picks.size} distinct`);

    // excludeCardId: pickNextCard honors exclusion.
    for (let i = 0; i < 100; i++) {
      const pick = Scheduler.pickNextCard(deckId, { excludeCardId: 'c_due' });
      if (pick.id === 'c_due') {
        VERIFY.assert('excludeCardId honored', false, 'picker returned excluded card');
        return;
      }
    }
    VERIFY.assert('excludeCardId honored', true);

    // excludeNew: new cards are excluded when flag set.
    for (let i = 0; i < 100; i++) {
      const pick = Scheduler.pickNextCard(deckId, { excludeNew: true });
      if (pick.id === 'c_new') {
        VERIFY.assert('excludeNew honored', false, 'picker returned new card');
        return;
      }
    }
    VERIFY.assert('excludeNew honored', true);

    // Empty deck: returns null.
    VERIFY.assertEqual('empty deck returns null',
      Scheduler.pickNextCard('__no_such_deck__', {}), null);

    // Only excluded card available: returns null.
    localStorage.setItem('flashcards_cards', JSON.stringify([cards[0]]));
    VERIFY.assertEqual('all cards excluded returns null',
      Scheduler.pickNextCard(deckId, { excludeCardId: 'c_due' }), null);
  } finally {
    if (originalSettings === null) localStorage.removeItem('flashcards_settings');
    else localStorage.setItem('flashcards_settings', originalSettings);
    if (originalReviews === null) localStorage.removeItem('flashcards_reviews');
    else localStorage.setItem('flashcards_reviews', originalReviews);
    if (originalCards === null) localStorage.removeItem('flashcards_cards');
    else localStorage.setItem('flashcards_cards', originalCards);
  }
});

// ---- getCardStats integration ----
window.TESTS.push(function () {
  VERIFY.group('getCardStats integration');

  // Seed localStorage with settings + a fake review sequence for a synthetic card.
  // We don't touch the real DECKS/CARDS collections; we write REVIEWS directly
  // and read them back through ReviewStorage.getCardStats.
  const originalSettings = localStorage.getItem('flashcards_settings');
  const originalReviews = localStorage.getItem('flashcards_reviews');

  try {
    SettingsStorage.reset();

    const cardId = '__verify_card__';
    const deckId = '__verify_deck__';
    const day = 86400000;
    const t0 = Date.now() - 10 * day;

    const synthetic = [
      { id: 'r1', cardId, deckId, startedAt: new Date(t0).toISOString(),
        answeredAt: new Date(t0).toISOString(), durationMs: 1000, outcome: 'correct' },
      { id: 'r2', cardId, deckId, startedAt: new Date(t0 + day).toISOString(),
        answeredAt: new Date(t0 + day).toISOString(), durationMs: 1000, outcome: 'correct' },
      { id: 'r3', cardId, deckId, startedAt: new Date(t0 + 2 * day).toISOString(),
        answeredAt: new Date(t0 + 2 * day).toISOString(), durationMs: 1000, outcome: 'incorrect' }
    ];
    localStorage.setItem('flashcards_reviews', JSON.stringify(synthetic));

    const stats = ReviewStorage.getCardStats(cardId);
    VERIFY.assertEqual('totalReviews = 3', stats.totalReviews, 3);
    VERIFY.assertApprox('stability = 2 (1→2→4→2)', stats.stability, 2);
    VERIFY.assertEqual('lastReviewedAt matches last event', stats.lastReviewedAt, t0 + 2 * day);
    VERIFY.assertEqual('streak = 0 (last was incorrect)', stats.streak, 0);

    // Empty history yields initialStability
    const emptyStats = ReviewStorage.getCardStats('__nonexistent__');
    VERIFY.assertApprox('empty history → stability = S₀', emptyStats.stability, 1.0);
    VERIFY.assertEqual('empty history → lastReviewedAt null', emptyStats.lastReviewedAt, null);
  } finally {
    if (originalSettings === null) localStorage.removeItem('flashcards_settings');
    else localStorage.setItem('flashcards_settings', originalSettings);
    if (originalReviews === null) localStorage.removeItem('flashcards_reviews');
    else localStorage.setItem('flashcards_reviews', originalReviews);
  }
});

// ---- SheetsService.parseCsv ----
// Note: test cells are chosen to not contain header keywords (q, a, question,
// answer, front, back, term, definition) so isHeaderRow doesn't misclassify
// data rows as headers.
window.TESTS.push(function () {
  VERIFY.group('parseCsv');

  // Plain three-column rows
  const plain = SheetsService.parseCsv('hello,world,exfirst\nfoo,blue,exsecond\n');
  VERIFY.assertEqual('plain CSV → 2 cards', plain.length, 2);
  VERIFY.assertEqual('plain CSV → card[0].question', plain[0].question, 'hello');
  VERIFY.assertEqual('plain CSV → card[1] extras', JSON.stringify(plain[1].extras),
    JSON.stringify([{ kind: 'example', label: 'Example', value: 'exsecond' }]));

  // Header row auto-skipped
  const withHeader = SheetsService.parseCsv('Question,Answer,Example\nhello,world,exfirst\n');
  VERIFY.assertEqual('header row skipped → 1 card', withHeader.length, 1);
  VERIFY.assertEqual('header row skipped → question value', withHeader[0].question, 'hello');

  // Quoted field with comma
  const withComma = SheetsService.parseCsv('"hello, world",blue,ex\n');
  VERIFY.assertEqual('quoted comma preserved', withComma[0].question, 'hello, world');

  // Escaped "" inside quoted field
  const withQuote = SheetsService.parseCsv('"hello ""world""",blue,ex\n');
  VERIFY.assertEqual('escaped "" produces literal quote', withQuote[0].question, 'hello "world"');

  // Embedded newline inside quoted field
  const withNewline = SheetsService.parseCsv('"line1\nline2",blue,ex\n');
  VERIFY.assertEqual('embedded newline inside quotes', withNewline[0].question, 'line1\nline2');

  // \r\n line terminator
  const crlf = SheetsService.parseCsv('hello,world,exfirst\r\nfoo,blue,exsecond\r\n');
  VERIFY.assertEqual('\\r\\n terminator → 2 cards', crlf.length, 2);

  // Trailing blank rows stripped
  const trailing = SheetsService.parseCsv('hello,world,exfirst\n\n\n');
  VERIFY.assertEqual('trailing blank rows stripped', trailing.length, 1);

  // Missing third column → example is ''
  const noExample = SheetsService.parseCsv('hello,world\n');
  VERIFY.assertEqual('missing example column → no extras', noExample[0].extras.length, 0);
});

// ---- SheetsService.parseSheetUrl ----
window.TESTS.push(function () {
  VERIFY.group('parseSheetUrl');

  const full = SheetsService.parseSheetUrl(
    'https://docs.google.com/spreadsheets/d/ABC123/edit#gid=456'
  );
  VERIFY.assertEqual('standard URL → spreadsheetId', full && full.spreadsheetId, 'ABC123');
  VERIFY.assertEqual('standard URL → gid', full && full.gid, '456');

  const noGid = SheetsService.parseSheetUrl(
    'https://docs.google.com/spreadsheets/d/XYZ789/edit'
  );
  VERIFY.assertEqual('no gid → default "0"', noGid && noGid.gid, '0');

  const withQuery = SheetsService.parseSheetUrl(
    'https://docs.google.com/spreadsheets/d/QRY111/edit?usp=sharing#gid=42'
  );
  VERIFY.assertEqual('URL with query params → gid', withQuery && withQuery.gid, '42');

  VERIFY.assertEqual('non-Sheets URL → null',
    SheetsService.parseSheetUrl('https://example.com/somewhere'), null);

  VERIFY.assertEqual('bare ID → null',
    SheetsService.parseSheetUrl('ABC123'), null);
});

// ---- CardStorage.syncCards round-trips ----
window.TESTS.push(async function () {
  VERIFY.group('syncCards round-trips');

  const originalCards = localStorage.getItem('flashcards_cards');
  const originalReviews = localStorage.getItem('flashcards_reviews');
  const originalDecks = localStorage.getItem('flashcards_decks');

  try {
    const deckId = '__verify_sync_deck__';
    // Start from a clean slate for the three collections we touch.
    localStorage.setItem('flashcards_cards', JSON.stringify([]));
    localStorage.setItem('flashcards_reviews', JSON.stringify([]));
    localStorage.setItem('flashcards_decks', JSON.stringify([]));

    // Initial sync: 3 rows
    const initial = [
      { question: 'q1', answer: 'a1', extras: [{ kind: 'example', label: 'Example', value: 'e1' }] },
      { question: 'q2', answer: 'a2', extras: [{ kind: 'example', label: 'Example', value: 'e2' }] },
      { question: 'q3', answer: 'a3', extras: [{ kind: 'example', label: 'Example', value: 'e3' }] }
    ];
    const r1 = await CardStorage.syncCards(deckId, initial);
    VERIFY.assertEqual('initial sync creates 3', r1.created, 3);

    // Capture q2's id so we can attach a review to it and verify log preservation
    const q2Id = await generateCardId(deckId, 'q2', 'a2');
    const fakeReview = {
      id: 'rev_q2',
      cardId: q2Id,
      deckId,
      startedAt: new Date().toISOString(),
      answeredAt: new Date().toISOString(),
      durationMs: 1000,
      outcome: 'correct'
    };
    localStorage.setItem('flashcards_reviews', JSON.stringify([fakeReview]));

    // Re-sync with one row added (q1, q2, q3 still present + q4 new)
    const added = [
      ...initial,
      { question: 'q4', answer: 'a4', extras: [] }
    ];
    const r2 = await CardStorage.syncCards(deckId, added);
    VERIFY.assertEqual('added row → creates 1', r2.created, 1);
    VERIFY.assertEqual('added row → archives 0', r2.archived, 0);

    // Re-sync with q2 removed → should archive exactly 1
    const removed = initial.filter(r => r.question !== 'q2').concat([
      { question: 'q4', answer: 'a4', extras: [] }
    ]);
    const r3 = await CardStorage.syncCards(deckId, removed);
    VERIFY.assertEqual('removed row → archives 1', r3.archived, 1);

    // Review events for archived q2 are still readable from the log
    const q2Reviews = ReviewStorage.getByCard(q2Id);
    VERIFY.assertEqual('archived card\'s review log preserved', q2Reviews.length, 1);

    // Edit q1's question text → old q1 archived, new card with different id created
    const edited = [
      { question: 'q1_edited', answer: 'a1', extras: [{ kind: 'example', label: 'Example', value: 'e1' }] },
      ...removed.filter(r => r.question !== 'q1')
    ];
    const oldQ1Id = await generateCardId(deckId, 'q1', 'a1');
    const newQ1Id = await generateCardId(deckId, 'q1_edited', 'a1');
    VERIFY.assert('edited text produces different id', oldQ1Id !== newQ1Id);
    await CardStorage.syncCards(deckId, edited);
    const oldQ1 = CardStorage.getById(oldQ1Id);
    const newQ1 = CardStorage.getById(newQ1Id);
    VERIFY.assert('old card archived after edit', oldQ1 && oldQ1.isArchived === true);
    VERIFY.assert('new card created after edit, not archived',
      newQ1 && newQ1.isArchived === false);
  } finally {
    if (originalCards === null) localStorage.removeItem('flashcards_cards');
    else localStorage.setItem('flashcards_cards', originalCards);
    if (originalReviews === null) localStorage.removeItem('flashcards_reviews');
    else localStorage.setItem('flashcards_reviews', originalReviews);
    if (originalDecks === null) localStorage.removeItem('flashcards_decks');
    else localStorage.setItem('flashcards_decks', originalDecks);
  }
});

// ---- SheetsService.parseTabList ----
window.TESTS.push(function () {
  VERIFY.group('parseTabList');

  const html =
    'items.push({name: "Noms propres", pageUrl: "https:\\/\\/x\\/htmlview\\/sheet?headers\\x3dtrue&gid=0", gid: "0",initialSheet: ("0" == gid)});' +
    'items.push({name: "d\\xe9monstratifs \\"x\\"", pageUrl: "https:\\/\\/x?gid=123", gid: "123",initialSheet: ("123" == gid)});' +
    'items.push({name: "Noms propres", pageUrl: "dup", gid: "0",initialSheet: false});';
  const tabs = SheetsService.parseTabList(html);
  VERIFY.assertEqual('finds 2 unique tabs', tabs.length, 2);
  VERIFY.assertEqual('first tab name', tabs[0] && tabs[0].name, 'Noms propres');
  VERIFY.assertEqual('first tab gid', tabs[0] && tabs[0].gid, '0');
  VERIFY.assertEqual('decodes \\x and \\" escapes', tabs[1] && tabs[1].name, 'démonstratifs "x"');
  VERIFY.assertEqual('second tab gid', tabs[1] && tabs[1].gid, '123');
  VERIFY.assertEqual('no tabs → empty list', SheetsService.parseTabList('<html></html>').length, 0);
});

// Note: words avoid 'a'/'q' so isHeaderRow doesn't eat first rows (see parseCsv note).
// ---- Categories: fetchSpreadsheet merge + syncCards + filtering ----
window.TESTS.push(async function () {
  VERIFY.group('categories');

  const originalFetch = window.fetch;
  const originalCards = localStorage.getItem('flashcards_cards');
  const pages = {
    htmlview:
      'items.push({name: "verbes", pageUrl: "u", gid: "0",initialSheet: true});' +
      'items.push({name: "animaux", pageUrl: "u", gid: "7",initialSheet: false});' +
      'items.push({name: "vide", pageUrl: "u", gid: "9",initialSheet: false});',
    '0': 'question,answer\nmordre,to bite\nloup,wolf\n',
    '7': 'loup,wolf,ex\nchien,dog\n',
    '9': ''
  };
  window.fetch = async (url) => {
    const key = url.endsWith('/htmlview') ? 'htmlview' : url.match(/gid=(\d+)/)[1];
    return new Response(pages[key], { status: 200 });
  };

  try {
    const r = await SheetsService.fetchSpreadsheet('SHEET');
    VERIFY.assert('fetchSpreadsheet succeeds', r.success, r.error);
    VERIFY.assertEqual('keeps all 3 tabs (incl. empty)', r.tabs.length, 3);
    VERIFY.assertEqual('merges duplicate word → 3 cards', r.cards.length, 3);
    const loup = r.cards.find(c => c.question === 'loup');
    VERIFY.assertEqual('duplicate word is in both categories',
      [...loup.facets['Catégorie']].sort().join(','), 'animaux,verbes');
    VERIFY.assertEqual('duplicate word picks up example', loup.extras[0].value, 'ex');
    VERIFY.assertEqual('tabs are the only dimension', JSON.stringify(r.dimensions), JSON.stringify(['Catégorie']));
    VERIFY.assertEqual('no categories field', 'categories' in loup, false);

    const deckId = '__verify_cat_deck__';
    localStorage.setItem('flashcards_cards', JSON.stringify([]));
    await CardStorage.syncCards(deckId, r.cards);

    // Move "mordre" from verbes to animaux: same card id, history kept.
    const mangerId = await generateCardId(deckId, 'mordre', 'to bite');
    const moved = r.cards.map(c => c.question === 'mordre' ? { ...c, facets: { 'Catégorie': ['animaux'] } } : c);
    const s = await CardStorage.syncCards(deckId, moved);
    VERIFY.assertEqual('moving a word archives nothing', s.archived, 0);
    VERIFY.assert('moved word keeps its card', CardStorage.getById(mangerId) && !CardStorage.getById(mangerId).isArchived);

    // Structured sheet: only #Type tabs make cards; tabs are not a dimension.
    window.fetch = async (url) => {
      const structured = {
        htmlview:
          'items.push({name: "Mots", pageUrl: "u", gid: "0",initialSheet: true});' +
          'items.push({name: "Ancien", pageUrl: "u", gid: "5",initialSheet: false});',
        '0': 'Français,Inuktitut,#Type,De,Glose,#Leçon\ncelui-ci,una,mot,,ABS.S,2\nceux-ci,ukua,forme,una,ABS.DP,4\n',
        '5': 'Français,Inuktitut\nchien,qimmiq\n'
      };
      const key = url.endsWith('/htmlview') ? 'htmlview' : url.match(/gid=(\d+)/)[1];
      return new Response(structured[key], { status: 200 });
    };
    const st = await SheetsService.fetchSpreadsheet('SHEET');
    VERIFY.assert('structured fetch succeeds', st.success, st.error);
    VERIFY.assertEqual('tab without #Type skipped', st.cards.map(c => c.answer).join(','), 'una,ukua');
    VERIFY.assertEqual('dimensions in column order', JSON.stringify(st.dimensions), JSON.stringify(['Type', 'Leçon']));
    VERIFY.assertEqual('no Catégorie facet', 'Catégorie' in st.cards[0].facets, false);
    VERIFY.assertEqual('family built on fetch', st.cards[1].family && st.cards[1].family.base, 'una');
    VERIFY.assertEqual('both tabs still listed', st.tabs.length, 2);

    // A failing (non-empty) tab fails the whole fetch, so sync never archives on partial data.
    window.fetch = async (url) => {
      if (url.includes('gid=7')) return new Response('', { status: 500 });
      const key = url.endsWith('/htmlview') ? 'htmlview' : url.match(/gid=(\d+)/)[1];
      return new Response(pages[key], { status: 200 });
    };
    const bad = await SheetsService.fetchSpreadsheet('SHEET');
    VERIFY.assert('one tab failing → whole fetch fails', !bad.success);
  } finally {
    window.fetch = originalFetch;
    if (originalCards === null) localStorage.removeItem('flashcards_cards');
    else localStorage.setItem('flashcards_cards', originalCards);
  }
});

// ---- CardExtras ----
window.TESTS.push(function () {
  VERIFY.group('CardExtras');
  const k = CardExtras.kindForHeader;
  VERIFY.assertEqual('Syllabaire', k('Syllabaire'), 'syllabic');
  VERIFY.assertEqual('Syllabic', k('Syllabic'), 'syllabic');
  VERIFY.assertEqual('SYLLABIQUE', k('SYLLABIQUE'), 'syllabic');
  VERIFY.assertEqual('inuktitut header', k('ᖃᓂᐅᔮᖅᐸᐃᑦ'), 'syllabic');
  VERIFY.assertEqual('padded Exemple', k('  Exemple '), 'example');
  VERIFY.assertEqual('Prononciation', k('Prononciation'), 'audio');
  VERIFY.assertEqual('Remarque', k('Remarque'), 'notes');
  VERIFY.assertEqual('Photo', k('Photo'), 'image');
  VERIFY.assertEqual('unknown → null', k('Genre'), null);
  VERIFY.assertEqual('substring is not a match', k('audio file'), null);

  const none = CardExtras.columnKinds(null, 5);
  VERIFY.assertEqual('no header → C is example', JSON.stringify(none[2]), JSON.stringify({ kind: 'example', label: 'Example' }));
  VERIFY.assertEqual('no header → D ignored', none[3], null);

  const h = CardExtras.columnKinds(['Français', 'Inuktitut', 'Phrase', 'Audio', 'Genre', ''], 6);
  VERIFY.assertEqual('unrecognized C → example labeled', JSON.stringify(h[2]), JSON.stringify({ kind: 'example', label: 'Phrase' }));
  VERIFY.assertEqual('D audio', h[3].kind, 'audio');
  VERIFY.assertEqual('unknown D+ → text', JSON.stringify(h[4]), JSON.stringify({ kind: 'text', label: 'Genre' }));
  VERIFY.assertEqual('empty D+ header → ignored', h[5], null);
  VERIFY.assertEqual('C syllabic when named', CardExtras.columnKinds(['q', 'a', 'Syllabic'], 3)[2].kind, 'syllabic');

  const cols = CardExtras.columnKinds(['q', 'a', 'Syllabic', 'Audio', 'Notes'], 5);
  const ex = CardExtras.fromRow(['Bienvenu', 'tungngasugit', ' ᑐᙵᓱᒋᑦ ', '   ', 'x'], cols);
  VERIFY.assertEqual('whitespace-only dropped, trimmed', JSON.stringify(ex),
    JSON.stringify([{ kind: 'syllabic', label: 'Syllabic', value: 'ᑐᙵᓱᒋᑦ' }, { kind: 'notes', label: 'Notes', value: 'x' }]));
  VERIFY.assertEqual('short row → no crash', CardExtras.fromRow(['a', 'b'], cols).length, 0);

  VERIFY.assertEqual('legacy example fallback', JSON.stringify(CardExtras.forCard({ example: 'e' })),
    JSON.stringify([{ kind: 'example', label: 'Example', value: 'e' }]));
  VERIFY.assertEqual('no extras → []', CardExtras.forCard({ example: null }).length, 0);

  const t = [{ kind: 'notes', label: 'Notes', value: '1' }];
  CardExtras.mergeInto(t, [{ kind: 'notes', label: 'Notes', value: '2' }, { kind: 'audio', label: 'Audio', value: 'u' }]);
  VERIFY.assertEqual('merge keeps first, adds missing', t.map(e => e.value).join(','), '1,u');

  const lay = CardExtras.layout({ extras: [
    { kind: 'image', label: 'Image', value: 'i' }, { kind: 'notes', label: 'Notes', value: 'n' },
    { kind: 'syllabic', label: 'Syllabic', value: 's' }, { kind: 'audio', label: 'Audio', value: 'u' },
    { kind: 'text', label: 'Genre', value: 'g' }] });
  VERIFY.assertEqual('layout syllabic', lay.syllabic.join(), 's');
  VERIFY.assertEqual('Glose header', k('Glose'), 'gloss');
  VERIFY.assertEqual('layout gloss', CardExtras.layout({ extras: [{ kind: 'gloss', label: 'Glose', value: 'ABS.S' }] }).gloss.join(), 'ABS.S');
  VERIFY.assertEqual('layout audio', lay.audio.join(), 'u');
  VERIFY.assertEqual('layout images', lay.images.join(), 'i');
  VERIFY.assertEqual('layout body order', lay.body.map(e => e.value).join(), 'n,g');
});

// ---- parseCsv backward compatibility ----
window.TESTS.push(function () {
  VERIFY.group('parseCsv backward compatibility');
  const P = t => SheetsService.parseCsv(t);
  const noHdr = P('chien,dog,ex1,junk\n');
  VERIFY.assertEqual('no header: C = example, D ignored', JSON.stringify(noHdr[0].extras),
    JSON.stringify([{ kind: 'example', label: 'Example', value: 'ex1' }]));
  VERIFY.assertEqual('no header, first word has "a": still dropped (unchanged)', P('chat,cat\nchien,dog\n').length, 1);
  VERIFY.assertEqual('header Exemple: skipped, C example', P('Question,Answer,Exemple\nchien,dog,e\n')[0].extras[0].kind, 'example');
  const phrase = P('Question,Answer,Phrase\nchien,dog,e\n');
  VERIFY.assertEqual('unrecognized C header: example', phrase[0].extras[0].kind, 'example');
  VERIFY.assertEqual('unrecognized C header: label kept', phrase[0].extras[0].label, 'Phrase');
  const newHdr = P('chien,dog,Syllabaire,Audio\nBienvenu,tungngasugit,ᑐᙵᓱᒋᑦ,http://x/t.mp3\n');
  VERIFY.assertEqual('C+ kind name makes row a header', newHdr.length, 1);
  VERIFY.assertEqual('syllabic + audio parsed', newHdr[0].extras.map(e => e.kind).join(), 'syllabic,audio');
  VERIFY.assertEqual('short row under header', P('Mot,Traduction,Syllabic,Audio\nchien,dog\n')[0].extras.length, 0);
  VERIFY.assertEqual('D+ text column shown', P('Question,Answer,Exemple,Genre\nchien,dog,e,m\n')[0].extras[1].label, 'Genre');
});

// ---- syncCards extras ----
window.TESTS.push(async function () {
  VERIFY.group('syncCards extras');
  const original = localStorage.getItem('flashcards_cards');
  try {
    const deckId = '__verify_extras__';
    const id = await generateCardId(deckId, 'chien', 'dog');
    localStorage.setItem('flashcards_cards', JSON.stringify([
      { id, deckId, question: 'chien', answer: 'dog', example: 'old', categories: [], isArchived: false }
    ]));
    const extras = [{ kind: 'syllabic', label: 'Syllabic', value: 'ᕿᒻᒥᖅ' }];
    const s = await CardStorage.syncCards(deckId, [{ question: 'chien', answer: 'dog', extras, facets: {} }]);
    const c = CardStorage.getById(id);
    VERIFY.assertEqual('legacy card updated, same id', s.updated, 1);
    VERIFY.assertEqual('extras stored', JSON.stringify(c.extras), JSON.stringify(extras));
    VERIFY.assertEqual('example key removed', 'example' in c, false);
    const s2 = await CardStorage.syncCards(deckId, [{ question: 'chien', answer: 'dog', extras, facets: {} }]);
    VERIFY.assertEqual('unchanged extras → no update', s2.updated, 0);
    await CardStorage.syncCards(deckId, [{ question: 'loup', answer: 'wolf', extras, facets: {} }]);
    const w = CardStorage.getById(await generateCardId(deckId, 'loup', 'wolf'));
    VERIFY.assertEqual('new card gets extras', w.extras[0].value, 'ᕿᒻᒥᖅ');
  } finally {
    if (original === null) localStorage.removeItem('flashcards_cards');
    else localStorage.setItem('flashcards_cards', original);
  }
});

// ---- Final review fix: legacy-only header match must not type columns ----
window.TESTS.push(function () {
  VERIFY.group('headerless tab misdetected as header (legacy rule)');
  const r = SheetsService.parseCsv('casa,house,La casa es grande.,irregular\nperro,dog,El perro ladra.,x\n');
  VERIFY.assertEqual('first row still dropped (unchanged)', r.length, 1);
  VERIFY.assertEqual('C label stays Example', r[0].extras[0].label, 'Example');
  VERIFY.assertEqual('D+ still ignored', r[0].extras.length, 1);
  const typed = SheetsService.parseCsv('Question,Answer,Phrase,Genre\nperro,dog,e,m\n');
  VERIFY.assertEqual('exact keyword header still types columns', typed[0].extras.map(e => e.label).join(), 'Phrase,Genre');
});

// ---- TextMatch: typed-answer checking (cases from the real sheet) ----
window.TESTS.push(function () {
  VERIFY.group('TextMatch.check');
  const uig = "uigui ou uiguiq (littéralement ‘un oui-oui’)\nuiguimiuq ou uiguirmiuq (littéralement ‘un du oui-oui’)";
  const ok = (typed, expected) => VERIFY.assertEqual(`"${typed}" accepted for "${expected.split('\n')[0]}"`, TextMatch.check(typed, expected).correct, true);
  const ko = (typed, expected) => VERIFY.assertEqual(`"${typed}" rejected for "${expected}"`, TextMatch.check(typed, expected).correct, false);
  ok('uiguiq', uig); ok('uiguimiuq', uig); ok('uigui', uig);
  ok('nani', 'nani(i) ?'); ok('nanii', 'nani(i) ?');
  ok('qimmiq', 'qimmiq (< qingmiq)');
  ok('ijautiik', 'ijauti-ik');
  ok('li', '-li');
  ok('elle va', 'Il/elle va'); ok('il va', 'Il/elle va');
  ok('male', 'homme / mâle ');
  ok('familles', 'la ou les familles');
  ok('famille', 'famille(s)'); ok('familles', 'famille(s)');
  ok('Fille', 'fille (daughter)');
  ok('boeuf musque', 'bœuf musqué');
  ok('oui, merci', 'oui, merci');
  ok('Ullaakkut', 'Ullaakkut (bonjour, matin)');
  ok('pensée', 'idée, pensée'); ok('idee pensee', 'idée, pensée');
  ok('Comment ça va, toi ?', 'Comment ça va, toi ?');
  ko('aiviq', 'aivuq'); ko('', 'aivuq'); ko('uiguq', uig);
  VERIFY.assertEqual('accents count when ignoreAccents is off', TextMatch.check('beluga', 'béluga', { accents: false }).correct, false);
  VERIFY.assertEqual('closest variant for a near miss', TextMatch.check('uiguk', uig).closest, 'uigui');
});

window.TESTS.push(function () {
  VERIFY.group('TextMatch.distance / diff / searchKey');
  VERIFY.assertEqual('ivvit/iviit = 1', TextMatch.distance('ivvit', 'iviit'), 1);
  VERIFY.assertEqual('transposition = 1', TextMatch.distance('abcd', 'abdc'), 1);
  VERIFY.assertEqual('substitution = 1', TextMatch.distance('aivuq', 'aiviq'), 1);
  VERIFY.assertEqual('identical = 0', TextMatch.distance('naaq', 'naaq'), 0);
  const d = TextMatch.diff('aiviq', 'aivuq');
  VERIFY.assertEqual('diff marks extra/missing', d.map(x => x.kind + ':' + x.t).join(' '), 'same:aiv extra:i missing:u same:q');
  VERIFY.assertEqual('searchKey drops accents and hyphens', TextMatch.searchKey('Ijauti-ik Béluga'), 'ijautiik beluga');
});

// ---- Direction + think time ----
window.TESTS.push(function () {
  VERIFY.group('direction-aware stats and think-time modulation');
  const originalReviews = localStorage.getItem('flashcards_reviews');
  const originalSettings = localStorage.getItem('flashcards_settings');
  try {
    SettingsStorage.reset();
    const day = 86400000, t0 = Date.now() - 10 * day;
    const ev = (id, extra) => ({ id, cardId: 'c_dir', deckId: 'd', startedAt: new Date(t0).toISOString(),
      answeredAt: new Date(t0 + Number(id.slice(1)) * 1000).toISOString(), durationMs: 1000, outcome: 'correct', ...extra });
    localStorage.setItem('flashcards_reviews', JSON.stringify([
      ev('e1'), ev('e2'),                                  // legacy: no direction, no thinkMs
      ev('e3', { direction: 'reverse', thinkMs: 2000 }),   // fast
      ev('e4', { direction: 'reverse', thinkMs: 15000 })   // slow
    ]));
    const fwd = ReviewStorage.getCardStats('c_dir');
    VERIFY.assertEqual('legacy events count as forward', fwd.totalReviews, 2);
    VERIFY.assertApprox('legacy stability unchanged (1×2×2)', fwd.stability, 4);
    const rev = ReviewStorage.getCardStats('c_dir', 'reverse');
    VERIFY.assertEqual('reverse memory is separate', rev.totalReviews, 2);
    VERIFY.assertApprox('fast ×1.3 then slow max(1, 2×0.7)', rev.stability, 1 * 2 * 1.3 * 1.4);
    VERIFY.assertEqual('avg think time', rev.avgThinkMs, 8500);
    VERIFY.assertEqual('fast streak broken by slow last answer', rev.fastStreak, 0);
    VERIFY.assertApprox('slow factor never below 1', Scheduler.successFactor({ thinkMs: 60000 }, { successMultiplier: 1.2, slowThresholdSec: 10, slowPenalty: 0.5 }), 1);
    ReviewStorage.update('e4', { outcome: 'incorrect' });
    VERIFY.assertEqual('update changes outcome', ReviewStorage.getCardStats('c_dir', 'reverse').incorrect, 1);
    ReviewStorage.delete('e4');
    VERIFY.assertEqual('delete removes event', ReviewStorage.getCardStats('c_dir', 'reverse').totalReviews, 1);
  } finally {
    if (originalReviews === null) localStorage.removeItem('flashcards_reviews');
    else localStorage.setItem('flashcards_reviews', originalReviews);
    if (originalSettings === null) localStorage.removeItem('flashcards_settings');
    else localStorage.setItem('flashcards_settings', originalSettings);
  }
});

// ---- Mnemonics ----
window.TESTS.push(function () {
  VERIFY.group('MnemonicStorage');
  const originalCards = localStorage.getItem('flashcards_cards');
  const originalMn = localStorage.getItem('flashcards_mnemonics');
  try {
    const deckId = '__verify_mn__';
    const c1 = { id: 'm1', deckId, question: 'famille(s)', answer: 'ilagiit', isArchived: false };
    const c2 = { id: 'm2', deckId, question: 'fille', answer: 'panik', isArchived: false };
    const c3 = { id: 'm3', deckId, question: 'Fille', answer: 'paniapik', isArchived: false };
    localStorage.setItem('flashcards_cards', JSON.stringify([c1, c2, c3]));
    MnemonicStorage.set(c1, 'il hérite');
    VERIFY.assertEqual('roundtrip', MnemonicStorage.get(c1), 'il hérite');
    const edited = { ...c1, id: 'm1b', answer: 'ilagiik' };
    localStorage.setItem('flashcards_cards', JSON.stringify([{ ...c1, isArchived: true }, edited, c2, c3]));
    VERIFY.assertEqual('survives an answer edit', MnemonicStorage.get(edited), 'il hérite');
    MnemonicStorage.set(c2, 'pa-nik');
    VERIFY.assertEqual('duplicate question keeps cards apart', MnemonicStorage.get(c3), '');
    MnemonicStorage.set(edited, '  ');
    VERIFY.assertEqual('empty text deletes', MnemonicStorage.get(edited), '');
    // Grouped card: keyed by ID, so a form joining (question grows) keeps it.
    const g1 = { id: 'mg', deckId, question: 'celui-ci', answer: 'una', items: [{ question: 'celui-ci', answer: 'una' }], isArchived: false };
    MnemonicStorage.set(g1, 'un, deux');
    const g2 = { ...g1, question: 'celui-ci / ceux-ci', answer: 'una / ukua', items: g1.items.concat([{ question: 'ceux-ci', answer: 'ukua' }]) };
    VERIFY.assertEqual('grouped: survives a form joining', MnemonicStorage.get(g2), 'un, deux');
    VERIFY.assertEqual('grouped: key by id', MnemonicStorage.key(g1), deckId + '|group|mg');
    VERIFY.assertEqual('plain card key unchanged', MnemonicStorage.key(c2), deckId + '|' + TextMatch.canon('fille') + '|' + TextMatch.canon('panik'));
    VERIFY.assertEqual('plain card with a grouped twin question not affected', MnemonicStorage.get({ ...c1, id: 'mx', question: 'celui-ci' }), '');
  } finally {
    if (originalCards === null) localStorage.removeItem('flashcards_cards');
    else localStorage.setItem('flashcards_cards', originalCards);
    if (originalMn === null) localStorage.removeItem('flashcards_mnemonics');
    else localStorage.setItem('flashcards_mnemonics', originalMn);
  }
});

// ---- Pairs ----
window.TESTS.push(function () {
  VERIFY.group('Pairs');
  const mk = (id, answer) => ({ id, question: id, answer });
  const cards = [mk('a', 'ivvili?'), mk('b', 'ivvilu'), mk('c', 'ai'), mk('d', 'au'),
    mk('e', 'qimmiq (< qingmiq)'), mk('f', 'qimmiit'), mk('g', 'aivuq'), mk('h', 'aiviq'), mk('i', 'aivuq')];
  const map = Pairs.neighbors(cards);
  VERIFY.assertEqual('ivvili?/ivvilu paired', (map.get('a') || []).join(), 'b');
  VERIFY.assertEqual('short words not paired', map.has('c') || map.has('d'), false);
  VERIFY.assertEqual('distance 2 not paired', map.has('e'), false);
  VERIFY.assertEqual('identical answers not paired with each other', (map.get('g') || []).join(), 'h');
  VERIFY.assertEqual('several neighbors listed', (map.get('h') || []).sort().join(), 'g,i');
  const R = { g: 0.9, i: 0.2 };
  VERIFY.assertEqual('weakest eligible partner', Pairs.pickPartner('h', map, () => true, id => R[id]), 'i');
  VERIFY.assertEqual('ineligible skipped', Pairs.pickPartner('h', map, id => id !== 'i', id => R[id]), 'g');
  VERIFY.assertEqual('none eligible → null', Pairs.pickPartner('h', map, () => false, id => R[id]), null);
  const more = Pairs.neighbors(cards.concat([
    { id: 'gr', question: 'x', answer: 'ivvilu', items: [{ question: 'x', answer: 'ivvilu' }] },
    { id: 'ph', question: 'y', answer: 'ivvilo', type: 'phrase' },
    { id: 'mo', question: 'z', answer: 'ivvilx', type: 'mot' },
    { id: 've', question: 'w', answer: 'ivvilz', type: 'verbe' },
    { id: 'fo', question: 'v', answer: 'ivvily', type: 'forme' }
  ]));
  VERIFY.assertEqual('grouped card not paired', more.has('gr'), false);
  VERIFY.assertEqual('phrase card not paired', more.has('ph'), false);
  VERIFY.assertEqual('mot card still paired', more.has('mo'), true);
  VERIFY.assertEqual('free #Type (verbe) still paired', more.has('ve'), true);
  VERIFY.assertEqual('forme card not paired', more.has('fo'), false);
});

// ---- Metadata columns ----
window.TESTS.push(function () {
  VERIFY.group('metadata columns');
  const j = JSON.stringify;
  const csv = 'Français,Inuktitut,#Type,De,Glose,Carte,#Leçon,#Thème\nceux-ci,ukua,forme,una,ABS.DP,abs,4,Démonstratifs; Pronoms\n';
  const rows = SheetsService.parseCsv(csv);
  VERIFY.assertEqual('structured: one row', rows.length, 1);
  const r = rows[0] || {};
  VERIFY.assertEqual('facets', j(r.facets), j({ Type: ['forme'], 'Leçon': ['4'], 'Thème': ['Démonstratifs', 'Pronoms'] }));
  VERIFY.assertEqual('type', r.type, 'forme');
  VERIFY.assertEqual('of', r.of, 'una');
  VERIFY.assertEqual('group', r.group, 'abs');
  VERIFY.assertEqual('only gloss extra', (r.extras || []).length === 1 && r.extras[0].kind === 'gloss' && r.extras[0].value === 'ABS.DP', true);

  const t = SheetsService.parseCsv('Français,Inuktitut,#Type\nvie,inuusiq,\n');
  VERIFY.assertEqual('#Type header recognized', t.length === 1 && t[0].question === 'vie', true);
  VERIFY.assertEqual('empty type = mot', t[0] && t[0].type, 'mot');
  VERIFY.assertEqual('empty type: facet Type = [mot]', j(t[0] && t[0].facets), j({ Type: ['mot'] }));
  const tv = SheetsService.parseCsv('Français,Inuktitut,#Type\naller,aullaq,verbe\n');
  VERIFY.assertEqual('free type kept as facet', j(tv[0] && tv[0].facets), j({ Type: ['verbe'] }));
  const bare = SheetsService.parseCsv('Français,Inuktitut,#,#Leçon\nchien,qimmiq,x,3\n');
  VERIFY.assertEqual('bare # column ignored', j(bare[0] && bare[0].facets), j({ 'Leçon': ['3'] }));
  VERIFY.assertEqual('bare # not a facet column', j(SheetsService.facetColumns('Français,Inuktitut,#,#Leçon\nchien,qimmiq,x,3\n')), j(['Leçon']));
  for (const h of ['#Typé', '# type', '#TYPE ']) {
    const csvH = `Français,Inuktitut,${h}\nvie,inuusiq,forme\n`;
    VERIFY.assertEqual(`hasTypeColumn "${h}"`, SheetsService.hasTypeColumn(csvH), true);
    VERIFY.assertEqual(`metaFromRow type via "${h}"`, (SheetsService.parseCsv(csvH)[0] || {}).type, 'forme');
  }
  VERIFY.assertEqual('hasTypeColumn: #Types is not #Type', SheetsService.hasTypeColumn('Français,Inuktitut,#Types\nvie,inuusiq,x\n'), false);

  const l = SheetsService.parseCsv('Français,Inuktitut,#Leçon\nchien,qimmiq,3\n');
  VERIFY.assertEqual('facet-only header counts as header', l.length, 1);

  const es = 'Français,Español,Ejemplo\nmesurer,medir,¿Cuánto?\n';
  VERIFY.assertEqual('hasTypeColumn true', SheetsService.hasTypeColumn(csv), true);
  VERIFY.assertEqual('hasTypeColumn false', SheetsService.hasTypeColumn(es), false);
  const s = SheetsService.parseCsv(es);
  VERIFY.assertEqual('spanish: one row', s.length, 1);
  VERIFY.assertEqual('spanish: no facets', j(s[0].facets), '{}');
  VERIFY.assertEqual('spanish: type mot', s[0].type, 'mot');
  VERIFY.assertEqual('spanish: extras unchanged (legacy header rule, label Example)', j(s[0].extras), j([{ kind: 'example', label: 'Example', value: '¿Cuánto?' }]));
});

// ---- Families: forms, phrases, grouped cards ----
window.TESTS.push(function () {
  VERIFY.group('families');
  const j = JSON.stringify;
  const row = (question, answer, o = {}) => ({
    question, answer,
    extras: o.gloss ? [{ kind: 'gloss', label: 'Glose', value: o.gloss }] : [],
    facets: o.facets || {},
    type: o.type || 'mot',
    of: o.of || '',
    group: o.group || ''
  });

  VERIFY.assertEqual('parseGloss ABS.DP', j(Families.parseGloss('ABS.DP')), j({ kase: 'ABS', number: 'DP' }));
  VERIFY.assertEqual('parseGloss one token → null', Families.parseGloss('terminaison'), null);
  VERIFY.assertEqual('parseGloss empty token → null', Families.parseGloss('ABS.'), null);
  VERIFY.assertEqual('matchKey ignores case/accents', Families.matchKey(' Ûna '), 'una');

  // Forms resolve to their base; paradigm on every card of the family.
  const fam = Families.buildCards([
    row('celui-ci', 'una', { gloss: 'ABS.S' }),
    row('ceux-ci', 'ukua', { type: 'forme', of: 'una', gloss: 'ABS.DP' }),
    row('celui-là', 'taanna')
  ]);
  VERIFY.assertEqual('family: 3 cards', fam.length, 3);
  const una = fam.find(c => c.answer === 'una') || {};
  const ukua = fam.find(c => c.answer === 'ukua') || {};
  const taanna = fam.find(c => c.answer === 'taanna') || {};
  VERIFY.assertEqual('form base', ukua.family && ukua.family.base, 'una');
  VERIFY.assertEqual('form baseMeaning', ukua.family && ukua.family.baseMeaning, 'celui-ci');
  VERIFY.assertEqual('form gloss', ukua.family && ukua.family.gloss, 'ABS.DP');
  VERIFY.assertEqual('base has no family field', 'family' in una, false);
  VERIFY.assertEqual('base paradigm cells', j(una.paradigm && una.paradigm.cells.ABS), j({ S: 'una', DP: 'ukua' }));
  VERIFY.assertEqual('form paradigm cells', j(ukua.paradigm && ukua.paradigm.cells.ABS), j({ S: 'una', DP: 'ukua' }));
  VERIFY.assertEqual('paradigm numbers', j(ukua.paradigm && ukua.paradigm.numbers), j(['S', 'DP']));
  VERIFY.assertEqual('paradigm cases', j(ukua.paradigm && ukua.paradigm.cases), j(['ABS']));
  VERIFY.assertEqual('form highlight', j(ukua.paradigm && ukua.paradigm.highlight), j(['ABS.DP']));
  VERIFY.assertEqual('base highlight', j(una.paradigm && una.paradigm.highlight), j(['ABS.S']));
  VERIFY.assertEqual('lone word: no paradigm', 'paradigm' in taanna, false);
  VERIFY.assertEqual('form card keeps its own text', ukua.question + '|' + ukua.type, 'ceux-ci|forme');

  // Rows of one family sharing Carte → one grouped card.
  const grp = Families.buildCards([
    row('celui-ci', 'una', { gloss: 'ABS.S', group: 'abs', facets: { 'Leçon': ['2'] } }),
    row('ceux-ci', 'ukua', { type: 'forme', of: 'una', gloss: 'ABS.DP', group: 'abs', facets: { 'Leçon': ['4'] } }),
    row('celui-là', 'taanna')
  ]);
  VERIFY.assertEqual('group: 2 cards', grp.length, 2);
  const g = grp.find(c => c.items) || {};
  VERIFY.assertEqual('group items answers', j((g.items || []).map(i => i.answer)), j(['una', 'ukua']));
  VERIFY.assertEqual('group items glosses', j((g.items || []).map(i => i.gloss)), j(['ABS.S', 'ABS.DP']));
  VERIFY.assertEqual('group idKey', j(g.idKey), j({ question: 'una|group', answer: 'abs' }));
  VERIFY.assertEqual('group facets union', j([...((g.facets || {})['Leçon'] || [])].sort()), j(['2', '4']));
  VERIFY.assertEqual('group question', g.question, 'celui-ci / ceux-ci');
  VERIFY.assertEqual('group answer', g.answer, 'una / ukua');
  VERIFY.assertEqual('group type', g.type, 'forme');
  VERIFY.assertEqual('group extras empty', j(g.extras), '[]');
  VERIFY.assertEqual('group highlight', j(g.paradigm && g.paradigm.highlight), j(['ABS.S', 'ABS.DP']));
  VERIFY.assertEqual('taanna still alone', grp.some(c => c.answer === 'taanna' && !c.items), true);

  // A single Carte row still makes a grouped card; Carte keys ignore case.
  const single = Families.buildCards([
    row('celui-ci', 'una', { gloss: 'ABS.S', group: 'abs' }),
    row('ceux-ci', 'ukua', { type: 'forme', of: 'una', gloss: 'ABS.DP' })
  ]);
  const sg = single.find(c => c.items) || {};
  VERIFY.assertEqual('single Carte: grouped card', (sg.items || []).length, 1);
  VERIFY.assertEqual('single Carte: idKey', j(sg.idKey), j({ question: 'una|group', answer: 'abs' }));
  VERIFY.assertEqual('single Carte: form stays alone', single.length, 2);
  const ci = Families.buildCards([
    row('celui-ci', 'una', { gloss: 'ABS.S', group: 'abs' }),
    row('ceux-ci', 'ukua', { type: 'forme', of: 'una', gloss: 'ABS.DP', group: 'ABS' })
  ]);
  VERIFY.assertEqual('Carte case-insensitive: one group of 2', ci.length === 1 && (ci[0].items || []).length, 2);
  VERIFY.assertEqual('Carte case-insensitive: idKey uses first value', j(ci[0] && ci[0].idKey), j({ question: 'una|group', answer: 'abs' }));
  VERIFY.assert('paradigm cells not shared between siblings',
    una.paradigm && ukua.paradigm && una.paradigm.cells.ABS !== ukua.paradigm.cells.ABS);

  // Phrase components.
  const ph = Families.buildCards([
    row('celui-là', 'taanna'),
    row('chien', 'qimmiq'),
    row('ce chien-là est blanc', 'taanna qimmiq qakurtaq', { type: 'phrase', of: 'taanna + qimmiq + nope' })
  ]);
  const phrase = ph.find(c => c.type === 'phrase') || {};
  VERIFY.assertEqual('phrase components', j(phrase.components), j([
    { text: 'taanna', meaning: 'celui-là' }, { text: 'qimmiq', meaning: 'chien' }, { text: 'nope', meaning: null }
  ]));
  VERIFY.assertEqual('phrase: no family', 'family' in phrase, false);

  // Homographs: mot preferred, case-insensitive.
  const homo = Families.buildCards([
    row('une phrase', 'una', { type: 'phrase' }),
    row('celui-ci', 'una'),
    row('ceux-ci', 'ukua', { type: 'forme', of: 'Una', gloss: 'ABS.DP' })
  ]);
  const hf = homo.find(c => c.answer === 'ukua') || {};
  VERIFY.assertEqual('homograph: mot preferred', hf.family && hf.family.baseMeaning, 'celui-ci');

  // Unresolved De: card built, no family.
  let unresolved;
  try {
    unresolved = Families.buildCards([row('chiens', 'qimmiit', { type: 'forme', of: 'qimmik', gloss: 'ABS.P' })]);
  } catch (err) {
    unresolved = null;
  }
  VERIFY.assertEqual('unresolved: one card', unresolved && unresolved.length, 1);
  VERIFY.assertEqual('unresolved: family shown as plain text', j(unresolved && unresolved[0].family), j({ base: 'qimmik', baseMeaning: null, gloss: 'ABS.P' }));
  VERIFY.assertEqual('unresolved: no paradigm', unresolved && 'paradigm' in unresolved[0], false);
  const fu0 = unresolved && CardExtras.faces(unresolved[0], 'forward');
  VERIFY.assertEqual('unresolved: back.formOf', fu0 && fu0.back.formOf && fu0.back.formOf.base, 'qimmik');
  const plainMot = Families.buildCards([row('chien', 'qimmiq', { of: 'qimmik' })])[0];
  VERIFY.assertEqual('mot with De: no family', 'family' in plainMot, false);

  // Free #Type values count as words when resolving De.
  const freeT = Families.buildCards([
    row('une phrase', 'aullaq', { type: 'phrase' }),
    row('partir', 'aullaq', { type: 'verbe' }),
    row('il part', 'aullaqtuq', { type: 'forme', of: 'aullaq', gloss: 'IND.3S' })
  ]);
  const ft = freeT.find(c => c.answer === 'aullaqtuq') || {};
  VERIFY.assertEqual('De prefers a verbe row over a phrase', ft.family && ft.family.baseMeaning, 'partir');

  // Grouped card keeps each row's non-gloss/syllabic extras on its item.
  const audio = { kind: 'audio', label: 'Audio', value: 'http://x/una.mp3' };
  const note = { kind: 'notes', label: 'Notes', value: 'proche' };
  const gx = Families.buildCards([
    { ...row('celui-ci', 'una', { gloss: 'ABS.S', group: 'abs' }), extras: [{ kind: 'gloss', label: 'Glose', value: 'ABS.S' }, { kind: 'syllabic', label: 'Syllabaire', value: 'ᐅᓇ' }, audio, note] },
    { ...row('ceux-ci', 'ukua', { type: 'forme', of: 'una', gloss: 'ABS.DP', group: 'abs' }), extras: [{ kind: 'gloss', label: 'Glose', value: 'ABS.DP' }, { kind: 'text', label: 'Genre', value: 'pl' }] }
  ])[0] || {};
  VERIFY.assertEqual('group item 0 extras (no gloss/syllabic)', j((gx.items || [])[0] && gx.items[0].extras), j([audio, note]));
  VERIFY.assertEqual('group item 1 extras', j((gx.items || [])[1] && gx.items[1].extras), j([{ kind: 'text', label: 'Genre', value: 'pl' }]));
  VERIFY.assertEqual('group item 0 syllabic kept', (gx.items || [])[0] && gx.items[0].syllabic, 'ᐅᓇ');
  VERIFY.assertEqual('group card extras still empty', j(gx.extras), '[]');
  const gf = CardExtras.faces(gx, 'forward');
  VERIFY.assertEqual('group fwd: line audio on back', j(gf.back.lines.map(l => l.audio)), j([['http://x/una.mp3'], []]));
  VERIFY.assertEqual('group fwd: line body on back', j(gf.back.lines.map(l => l.body.map(e => e.value))), j([['proche'], ['pl']]));
  VERIFY.assertEqual('group fwd: front lines bare', gf.front.lines.every(l => !l.audio.length && !l.body.length && !l.images.length), true);
  VERIFY.assertEqual('group fwd: no card-level audio/body', gf.back.audio.length + gf.back.body.length, 0);
  const gr = CardExtras.faces(gx, 'reverse');
  VERIFY.assertEqual('group rev: line audio follows column B (front)', j(gr.front.lines.map(l => l.audio)), j([['http://x/una.mp3'], []]));
  VERIFY.assertEqual('group rev: line body on answer side (back)', j(gr.back.lines.map(l => l.body.map(e => e.value))), j([['proche'], ['pl']]));
  VERIFY.assertEqual('group rev: front lines no body', gr.front.lines.every(l => !l.body.length), true);

  // Spanish regression: no metadata → identical cards, no extra keys.
  const esRows = [
    row('mesurer', 'medir'),
    { ...row('maison', 'casa'), extras: [{ kind: 'example', label: 'Example', value: 'Mi casa' }] }
  ];
  VERIFY.assertEqual('spanish: identical output', j(Families.buildCards(esRows)),
    j(esRows.map(r => ({ question: r.question, answer: r.answer, extras: r.extras, facets: {}, type: 'mot' }))));
});

// ---- Facets: stored on cards, filtered by dimension ----
window.TESTS.push(async function () {
  VERIFY.group('facets');
  const keys = ['flashcards_cards', 'flashcards_reviews', 'flashcards_decks'];
  const saved = keys.map(k => localStorage.getItem(k));
  const card = (question, answer, facets) => ({ question, answer, extras: [], facets, type: 'mot' });
  const names = (dims) => JSON.stringify(dims.map(d => d.name));

  try {
    for (const k of keys) localStorage.setItem(k, JSON.stringify([]));
    const d = '__verify_facets_deck__';
    localStorage.setItem('flashcards_decks', JSON.stringify([{ id: d, name: 'F', dimensions: ['Thème', 'Leçon'] }]));

    const base = [
      card('arbre', 'a', { 'Leçon': ['2'] }),
      card('bois', 'b', { 'Leçon': ['4'], 'Thème': ['Animaux'] }),
      card('ciel', 'c', {})
    ];
    await CardStorage.syncCards(d, base);
    VERIFY.assertEqual('null filters → all 3', CardStorage.getByDeckAndFilters(d, null).length, 3);
    VERIFY.assertEqual('OR within a dimension', CardStorage.getByDeckAndFilters(d, { 'Leçon': ['2', '4'] }).length, 2);
    VERIFY.assertEqual('AND across dimensions',
      CardStorage.getByDeckAndFilters(d, { 'Leçon': ['4'], 'Thème': ['Animaux'] }).length, 1);
    VERIFY.assertEqual('null dimension = no restriction', CardStorage.getByDeckAndFilters(d, { 'Thème': null }).length, 3);
    const stored = CardStorage.getAll().find(c => c.question === 'bois');
    VERIFY.assertEqual('stored card keeps facets', JSON.stringify(stored.facets), JSON.stringify(base[1].facets));
    VERIFY.assertEqual('stored card has no categories', 'categories' in stored, false);

    VERIFY.assertEqual('dimensionValues omits single-value dims', names(CardStorage.dimensionValues(d)), JSON.stringify(['Leçon']));
    const lecon = CardStorage.dimensionValues(d)[0];
    VERIFY.assertEqual('dimensionValues values + counts', JSON.stringify(lecon && lecon.values),
      JSON.stringify([{ value: '2', count: 1 }, { value: '4', count: 1 }]));
    await CardStorage.syncCards(d, [...base, card('dune', 'e', { 'Thème': ['Plantes'] })]);
    VERIFY.assertEqual('dimensionValues in deck.dimensions order', names(CardStorage.dimensionValues(d)), JSON.stringify(['Thème', 'Leçon']));

    const picked = Scheduler.pickNextCard(d, { filters: { 'Leçon': ['2'] } });
    VERIFY.assertEqual('pickNextCard honors filters', picked && picked.question, 'arbre');

    // Grouped card: adding an item keeps its id and history.
    const g = '__verify_facets_group__';
    const item = (question, answer) => ({ question, answer, gloss: '', syllabic: '' });
    const grouped = (items) => ({
      question: items.map(x => x.question).join(' / '), answer: items.map(x => x.answer).join(' / '),
      extras: [], facets: {}, type: 'forme', items, idKey: { question: 'una|group', answer: 'abs' }
    });
    const two = [item('celui-ci', 'una'), item('ceux-ci', 'ukua')];
    await CardStorage.syncCards(g, [grouped(two)]);
    const gid = await generateCardId(g, 'una|group', 'abs');
    VERIFY.assert('grouped card id from idKey', !!CardStorage.getById(gid));
    VERIFY.assertEqual('idKey not stored', CardStorage.getById(gid) && 'idKey' in CardStorage.getById(gid), false);
    const now = new Date().toISOString();
    localStorage.setItem('flashcards_reviews', JSON.stringify([
      { id: 'rev_g', cardId: gid, deckId: g, startedAt: now, answeredAt: now, durationMs: 1000, outcome: 'correct' }
    ]));
    const s2 = await CardStorage.syncCards(g, [grouped([...two, item('ces deux-ci', 'ukuak')])]);
    VERIFY.assertEqual('adding an item creates nothing', s2.created, 0);
    VERIFY.assertEqual('adding an item updates the card', s2.updated, 1);
    VERIFY.assertEqual('grouped card now has 3 items', (CardStorage.getById(gid).items || []).length, 3);
    VERIFY.assertEqual('grouped card history kept', ReviewStorage.getCardStats(gid).totalReviews, 1);
    const s3 = await CardStorage.syncCards(g, [grouped([...two, item('ces deux-ci', 'ukuak')])]);
    VERIFY.assertEqual('unchanged re-sync updates nothing', s3.updated, 0);

    // Legacy card: categories (gids) mapped to tab names.
    const l = '__verify_facets_legacy__';
    const decks = JSON.parse(localStorage.getItem('flashcards_decks'));
    decks.push({ id: l, name: 'L', tabs: [{ gid: '7', name: 'Animaux' }] });
    localStorage.setItem('flashcards_decks', JSON.stringify(decks));
    const cards = JSON.parse(localStorage.getItem('flashcards_cards'));
    cards.push({ id: 'legacy1', deckId: l, question: 'loup', answer: 'wolf', extras: [], categories: ['7'], isArchived: false });
    localStorage.setItem('flashcards_cards', JSON.stringify(cards));
    VERIFY.assertEqual('legacy categories → Catégorie facet',
      CardStorage.getByDeckAndFilters(l, { 'Catégorie': ['Animaux'] }).length, 1);
    VERIFY.assertEqual('legacy: other category excluded',
      CardStorage.getByDeckAndFilters(l, { 'Catégorie': ['Verbes'] }).length, 0);

    // Catégorie values follow deck.tabs, not stored card order.
    const o = '__verify_facets_taborder__';
    const decks2 = JSON.parse(localStorage.getItem('flashcards_decks'));
    decks2.push({ id: o, name: 'O', tabs: [{ gid: '1', name: 'Animaux' }, { gid: '2', name: 'Verbes' }, { gid: '3', name: 'Couleurs' }] });
    localStorage.setItem('flashcards_decks', JSON.stringify(decks2));
    const cards2 = JSON.parse(localStorage.getItem('flashcards_cards'));
    cards2.push(
      { id: 'ord1', deckId: o, question: 'rouge', answer: 'red', extras: [], categories: ['3'], isArchived: false },
      { id: 'ord2', deckId: o, question: 'autre', answer: 'other', extras: [], facets: { 'Catégorie': ['Hors onglet'] }, isArchived: false },
      { id: 'ord3', deckId: o, question: 'manger', answer: 'eat', extras: [], categories: ['2'], isArchived: false },
      { id: 'ord4', deckId: o, question: 'loup', answer: 'wolf', extras: [], categories: ['1'], isArchived: false }
    );
    localStorage.setItem('flashcards_cards', JSON.stringify(cards2));
    const catDim = CardStorage.dimensionValues(o).find(x => x.name === 'Catégorie');
    VERIFY.assertEqual('Catégorie values follow deck.tabs order, unknown last',
      JSON.stringify(catDim && catDim.values.map(v => v.value)), JSON.stringify(['Animaux', 'Verbes', 'Couleurs', 'Hors onglet']));
  } finally {
    keys.forEach((k, i) => saved[i] === null ? localStorage.removeItem(k) : localStorage.setItem(k, saved[i]));
  }
});

// ---- Session picker: one filter row per dimension ----
window.TESTS.push(async function () {
  VERIFY.group('picker filters');
  const eq = (label, a, b) => VERIFY.assertEqual(label, JSON.stringify(a), JSON.stringify(b));
  const dimsIn = [
    { name: 'Leçon', values: [{ value: '2', count: 3 }, { value: '4', count: 2 }] },
    { name: 'Thème', values: [{ value: 'famille', count: 4 }, { value: 'nature', count: 1 }] }
  ];
  const fresh = PickerFilters.init(dimsIn, null);
  eq('no last filters → every dim all', fresh.map(d => d.all), [true, true]);
  VERIFY.assertEqual('all → filters null', PickerFilters.filters(fresh), null);
  VERIFY.assert('all → can start', PickerFilters.canStart(fresh));

  PickerFilters.toggleValue(fresh, 'Leçon', '4');
  eq('ticking a value under Tous selects just it',
    PickerFilters.filters(fresh), { 'Leçon': ['4'] });
  PickerFilters.toggleValue(fresh, 'Leçon', '2');
  eq('second value added', fresh[0].selected, ['4', '2']);
  PickerFilters.toggleValue(fresh, 'Leçon', '4');
  PickerFilters.toggleValue(fresh, 'Leçon', '2');
  VERIFY.assert('restricted dim with nothing selected → cannot start', !PickerFilters.canStart(fresh));
  PickerFilters.toggleAll(fresh, 'Leçon');
  VERIFY.assert('Tous again → can start', PickerFilters.canStart(fresh));

  const two = PickerFilters.init(dimsIn, null);
  PickerFilters.toggleValue(two, 'Leçon', '4');
  PickerFilters.toggleValue(two, 'Thème', 'nature');
  eq('two dims → both in filters',
    PickerFilters.filters(two), { 'Leçon': ['4'], 'Thème': ['nature'] });
  eq('toLast keeps null for all dims',
    PickerFilters.toLast(PickerFilters.init(dimsIn, { 'Leçon': ['2'] })), { 'Leçon': ['2'], 'Thème': null });

  const restored = PickerFilters.init(dimsIn, { 'Leçon': ['4', 'gone'], 'Thème': null, 'Autre': ['x'] });
  eq('restore: unknown values dropped', restored[0].selected, ['4']);
  VERIFY.assertEqual('restore: null dim is all', restored[1].all, true);
  VERIFY.assertEqual('restore: only vanished values → all',
    PickerFilters.init(dimsIn, { 'Leçon': ['gone'] })[0].all, true);

  const legacy = { tabs: [{ gid: '0', name: 'Animaux' }, { gid: '7', name: 'Verbes' }], lastCategories: ['7', '99'] };
  VERIFY.assertEqual('tabName', DeckStorage.tabName(legacy, '7'), 'Verbes');
  VERIFY.assertEqual('tabName unknown → gid', DeckStorage.tabName(legacy, '99'), '99');
  eq('legacy lastCategories → Catégorie names',
    DeckStorage.lastFilters(legacy), { 'Catégorie': ['Verbes', '99'] });
  VERIFY.assertEqual('legacy lastCategories null → all',
    DeckStorage.lastFilters({ tabs: [], lastCategories: null }), null);
  eq('lastFilters wins over lastCategories',
    DeckStorage.lastFilters({ ...legacy, lastFilters: { 'Catégorie': null } }), { 'Catégorie': null });
});

// ---- Card faces for forms, phrases and groups ----
window.TESTS.push(async function () {
  VERIFY.group('faces');
  const j = JSON.stringify;
  const row = (question, answer, o = {}) => ({
    question, answer,
    extras: o.gloss ? [{ kind: 'gloss', label: 'Glose', value: o.gloss }] : [],
    facets: {}, type: o.type || 'mot', of: o.of || '', group: o.group || ''
  });
  const fam = Families.buildCards([
    row('celui-ci', 'una', { gloss: 'ABS.S' }),
    row('ceux-ci', 'ukua', { type: 'forme', of: 'una', gloss: 'ABS.DP' }),
    row('chien', 'qimmiq'),
    row('ce chien-ci', 'una qimmiq', { type: 'phrase', of: 'una + qimmiq + nope' })
  ]);
  const ukuaCard = fam.find(c => c.answer === 'ukua');
  const fu = CardExtras.faces(ukuaCard, 'forward');
  VERIFY.assertEqual('form: back.formOf', j(fu.back.formOf), j({ base: 'una', baseMeaning: 'celui-ci', gloss: 'ABS.DP' }));
  VERIFY.assertEqual('form: front.formOf null', fu.front.formOf, null);
  VERIFY.assertEqual('form: back.paradigm', j(fu.back.paradigm), j(ukuaCard.paradigm));
  VERIFY.assertEqual('form: front.paradigm null', fu.front.paradigm, null);
  const ru = CardExtras.faces(ukuaCard, 'reverse');
  VERIFY.assertEqual('form reverse: formOf on answer side', j(ru.back.formOf), j(fu.back.formOf));
  VERIFY.assertEqual('form reverse: front.formOf null', ru.front.formOf, null);

  const phrase = fam.find(c => c.type === 'phrase');
  const fp = CardExtras.faces(phrase, 'forward');
  VERIFY.assertEqual('phrase: back.components', j(fp.back.components), j(phrase.components));
  VERIFY.assertEqual('phrase: front.components null', fp.front.components, null);

  const grp = Families.buildCards([
    row('celui-ci', 'una', { gloss: 'ABS.S', group: 'abs' }),
    row('ceux-ci', 'ukua', { type: 'forme', of: 'una', gloss: 'ABS.DP', group: 'abs' })
  ])[0];
  const fg = CardExtras.faces(grp, 'forward');
  VERIFY.assertEqual('group fwd: front texts', j(fg.front.lines.map(l => l.text)), j(['celui-ci', 'ceux-ci']));
  VERIFY.assertEqual('group fwd: front gloss', fg.front.lines[1].gloss, 'ABS.DP');
  VERIFY.assertEqual('group fwd: back texts', j(fg.back.lines.map(l => l.text)), j(['una', 'ukua']));
  VERIFY.assertEqual('group fwd: back no gloss', fg.back.lines.every(l => !l.gloss), true);
  const rg = CardExtras.faces(grp, 'reverse');
  VERIFY.assertEqual('group rev: front texts', j(rg.front.lines.map(l => l.text)), j(['una', 'ukua']));
  VERIFY.assertEqual('group rev: front no gloss', rg.front.lines.every(l => !l.gloss), true);
  VERIFY.assertEqual('group rev: back texts', j(rg.back.lines.map(l => l.text)), j(['celui-ci', 'ceux-ci']));
  VERIFY.assertEqual('group rev: back gloss', rg.back.lines[0].gloss, 'ABS.S');
  VERIFY.assertEqual('group: paradigm on back', j(fg.back.paradigm && fg.back.paradigm.highlight), j(['ABS.S', 'ABS.DP']));

  const es = { question: 'maison', answer: 'casa', extras: [{ kind: 'example', label: 'Example', value: 'Mi casa' }], facets: {}, type: 'mot' };
  for (const dir of ['forward', 'reverse']) {
    const f = CardExtras.faces(es, dir);
    for (const side of ['front', 'back']) {
      VERIFY.assert(`plain ${dir} ${side}: no structured fields`,
        ['formOf', 'paradigm', 'components', 'lines'].every(k => f[side][k] == null));
    }
  }

  // Expected answers and typed checking.
  VERIFY.assertEqual('expected plain forward', CardExtras.expected(es, 'forward'), 'casa');
  VERIFY.assertEqual('expected plain reverse', CardExtras.expected(es, 'reverse'), 'maison');
  VERIFY.assertEqual('expected group forward', j(CardExtras.expected(grp, 'forward')), j(['una', 'ukua']));
  VERIFY.assertEqual('expected group reverse', j(CardExtras.expected(grp, 'reverse')), j(['celui-ci', 'ceux-ci']));
  const ok = CardExtras.check(grp, ['una', 'ukua'], 'forward');
  VERIFY.assertEqual('group check all right', ok.correct, true);
  VERIFY.assertEqual('group check parts', ok.parts.length, 2);
  const bad = CardExtras.check(grp, ['una', 'ukuu'], 'forward');
  VERIFY.assertEqual('group check one wrong → card wrong', bad.correct, false);
  VERIFY.assertEqual('group check part results', j(bad.parts.map(p => p.correct)), j([true, false]));
  VERIFY.assertEqual('group check missing input', CardExtras.check(grp, ['una'], 'forward').correct, false);
  VERIFY.assertEqual('group check non-array typed', CardExtras.check(grp, undefined, 'forward').correct, false);
  VERIFY.assertEqual('plain check', CardExtras.check(es, 'casa', 'forward').correct, true);
  VERIFY.assertEqual('plain check has no parts', 'parts' in CardExtras.check(es, 'casa', 'forward'), false);
});
