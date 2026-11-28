/**
 * Storage Module - localStorage wrapper with CRUD operations
 * Handles persistence for Decks, Cards, ReviewEvents, and Settings
 */

const STORAGE_KEYS = {
  DECKS: 'flashcards_decks',
  CARDS: 'flashcards_cards',
  REVIEWS: 'flashcards_reviews',
  SETTINGS: 'flashcards_settings',
  MNEMONICS: 'flashcards_mnemonics'
};

const DEFAULT_SETTINGS = {
  successMultiplier: 2.0,     // S grows by this factor on correct
  failureMultiplier: 0.5,     // S shrinks by this factor on incorrect
  initialStability: 1.0,      // days; S for first review
  minStability: 0.5,          // days; floor so S never collapses
  newCardsPerSession: 0,       // cap on brand-new cards per session (0 = unlimited)
  pickerAlpha: 1.0,           // exponent on (1 − R) in the session picker; higher = sharper bias to due cards
  fastThresholdSec: 3,        // think time at or under this = "knew it cold"
  slowThresholdSec: 10,       // think time at or over this = "had to think"
  fastBonus: 1.3,             // successMultiplier × this on a fast correct answer
  slowPenalty: 0.7,           // successMultiplier × this on a slow correct answer (never below 1)
  ignoreAccents: true,        // typed answers: accents don't count
  groupSimilar: true          // show look-alike words side by side
};

/**
 * Generic storage operations
 */
const Storage = {
  /**
   * Get data from localStorage
   * @param {string} key - Storage key
   * @param {*} defaultValue - Default value if key doesn't exist
   * @returns {*} Parsed data or default value
   */
  get(key, defaultValue = null) {
    try {
      const data = localStorage.getItem(key);
      return data ? JSON.parse(data) : defaultValue;
    } catch (error) {
      console.error(`Storage.get error for key ${key}:`, error);
      return defaultValue;
    }
  },

  /**
   * Set data in localStorage
   * @param {string} key - Storage key
   * @param {*} value - Value to store (will be JSON stringified)
   */
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.error(`Storage.set error for key ${key}:`, error);
      throw new Error('Enregistrement impossible : le stockage est peut-être plein.');
    }
  },

  /**
   * Remove data from localStorage
   * @param {string} key - Storage key
   */
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch (error) {
      console.error(`Storage.remove error for key ${key}:`, error);
    }
  },

  /**
   * Clear all app data
   */
  clearAll() {
    Object.values(STORAGE_KEYS).forEach(key => this.remove(key));
  }
};

/**
 * Generate a unique ID
 * @param {string} prefix - ID prefix (e.g., 'deck', 'rev')
 * @returns {string} Unique ID
 */
function generateId(prefix = 'id') {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 8);
  return `${prefix}_${timestamp}${random}`;
}

/**
 * Generate a stable card ID using SHA-256 hash
 * @param {string} deckId - Deck ID
 * @param {string} question - Card question
 * @param {string} answer - Card answer
 * @returns {Promise<string>} 16-character hex hash
 */
async function generateCardId(deckId, question, answer) {
  const normalized = `${deckId}:${question.trim().toLowerCase()}:${answer.trim().toLowerCase()}`;
  const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Deck operations
 */
const DeckStorage = {
  getAll() {
    return Storage.get(STORAGE_KEYS.DECKS, []);
  },

  getById(id) {
    const decks = this.getAll();
    return decks.find(d => d.id === id) || null;
  },

  create(deck) {
    const decks = this.getAll();
    const newDeck = {
      id: generateId('deck'),
      name: deck.name || 'Untitled Deck',
      spreadsheetId: deck.spreadsheetId || null,
      gid: deck.gid || null,
      csvUrl: deck.csvUrl || null,
      lastSyncedAt: null,
      createdAt: new Date().toISOString(),
      ...deck
    };
    decks.push(newDeck);
    Storage.set(STORAGE_KEYS.DECKS, decks);
    return newDeck;
  },

  update(id, updates) {
    const decks = this.getAll();
    const index = decks.findIndex(d => d.id === id);
    if (index === -1) return null;
    
    decks[index] = { ...decks[index], ...updates };
    Storage.set(STORAGE_KEYS.DECKS, decks);
    return decks[index];
  },

  delete(id) {
    const decks = this.getAll();
    const filtered = decks.filter(d => d.id !== id);
    Storage.set(STORAGE_KEYS.DECKS, filtered);
    // Also archive all cards in this deck
    CardStorage.archiveByDeck(id);
  },

  /** Name of a deck tab by gid (the gid itself when the tab is unknown). */
  tabName(deck, gid) {
    const t = ((deck && deck.tabs) || []).find(x => x.gid === gid);
    return t ? t.name : gid;
  },

  /**
   * Last session-picker filters of a deck: `lastFilters`, or for decks saved
   * before facets, `lastCategories` (tab gids) read as the "Catégorie"
   * dimension. null = everything.
   * @returns {Object<string, string[]|null>|null}
   */
  lastFilters(deck) {
    if (!deck) return null;
    if (deck.lastFilters !== undefined) return deck.lastFilters;
    if (Array.isArray(deck.lastCategories) && deck.lastCategories.length) {
      return { 'Catégorie': deck.lastCategories.map(g => this.tabName(deck, g)) };
    }
    return null;
  }
};

/**
 * Session picker filter state, one entry per dimension:
 * `{ name, values: [{value, count}], all, selected: string[] }`.
 * Pure helpers; the Alpine store in app.js holds the array.
 */
const PickerFilters = {
  /**
   * Picker rows from `CardStorage.dimensionValues` output, preselected from
   * `last` (`{[dim]: string[] | null}`). Values no longer in the deck are
   * dropped; a dimension left with nothing selected falls back to "all".
   */
  init(dimensions, last) {
    return dimensions.map(d => {
      const known = new Set(d.values.map(v => v.value));
      const prev = last && Array.isArray(last[d.name]) ? last[d.name].filter(v => known.has(v)) : [];
      return { name: d.name, values: d.values, all: prev.length === 0, selected: prev };
    });
  },

  toggleAll(dims, name) {
    const d = dims.find(x => x.name === name);
    if (d) d.all = !d.all;
  },

  /** Ticking a value while "Tous" is on switches to just that value. */
  toggleValue(dims, name, value) {
    const d = dims.find(x => x.name === name);
    if (!d) return;
    if (d.all) {
      d.all = false;
      d.selected = [value];
      return;
    }
    d.selected = d.selected.includes(value) ? d.selected.filter(v => v !== value) : [...d.selected, value];
  },

  /** Card filters (`{[dim]: values}`), or null when every dimension is "all". */
  filters(dims) {
    const out = {};
    for (const d of dims) if (!d.all) out[d.name] = [...d.selected];
    return Object.keys(out).length ? out : null;
  },

  /** False when a restricted dimension has nothing selected. */
  canStart(dims) {
    return dims.every(d => d.all || d.selected.length > 0);
  },

  /** What to persist as `deck.lastFilters`: every shown dimension, null = all. */
  toLast(dims) {
    const out = {};
    for (const d of dims) out[d.name] = d.all ? null : [...d.selected];
    return out;
  }
};

/**
 * Card operations
 */
const CardStorage = {
  getAll() {
    return Storage.get(STORAGE_KEYS.CARDS, []);
  },

  getByDeck(deckId, includeArchived = false) {
    const cards = this.getAll();
    return cards.filter(c => c.deckId === deckId && (includeArchived || !c.isArchived));
  },

  /**
   * Facets of a card: `card.facets`, or for legacy cards (tab gids in
   * `categories`) `{ 'Catégorie': [tab names] }` via `deck.tabs`.
   * @returns {Object<string, string[]>}
   */
  facetsOf(card, deck) {
    if (card.facets) return card.facets;
    if (!card.categories) return {};
    return { 'Catégorie': card.categories.map(gid => DeckStorage.tabName(deck, gid)) };
  },

  /**
   * Active cards of a deck matching `filters` ({[dim]: values[]}). A dimension
   * absent or null is unrestricted; values OR within a dimension, AND across.
   * `filters` null/undefined means all cards.
   */
  getByDeckAndFilters(deckId, filters) {
    const cards = this.getByDeck(deckId);
    if (!filters) return cards;
    const active = Object.entries(filters).filter(([, values]) => values);
    if (active.length === 0) return cards;
    const deck = DeckStorage.getById(deckId);
    return cards.filter(c => {
      const facets = this.facetsOf(c, deck);
      return active.every(([dim, values]) => (facets[dim] || []).some(v => values.includes(v)));
    });
  },

  /**
   * Filterable dimensions of a deck: [{ name, values: [{value, count}] }],
   * in `deck.dimensions` order (then first appearance), values in first
   * appearance order ("Catégorie" values in `deck.tabs` order). Dimensions with fewer than 2 values are omitted.
   */
  dimensionValues(deckId) {
    const deck = DeckStorage.getById(deckId);
    const counts = new Map(); // dim -> Map(value -> count)
    for (const card of this.getByDeck(deckId)) {
      for (const [dim, values] of Object.entries(this.facetsOf(card, deck))) {
        if (!counts.has(dim)) counts.set(dim, new Map());
        const m = counts.get(dim);
        for (const v of values) m.set(v, (m.get(v) || 0) + 1);
      }
    }
    const order = ((deck && deck.dimensions) || []).filter(d => counts.has(d));
    for (const d of counts.keys()) if (!order.includes(d)) order.push(d);
    // Categories follow the spreadsheet's tab order (unknown names last).
    const tabNames = ((deck && deck.tabs) || []).map(t => t.name);
    const rank = v => { const i = tabNames.indexOf(v); return i === -1 ? tabNames.length : i; };
    return order
      .map(name => {
        let values = [...counts.get(name)].map(([value, count]) => ({ value, count }));
        if (name === 'Catégorie' && tabNames.length) {
          values = values.map((v, i) => ({ v, i }))
            .sort((x, y) => (rank(x.v.value) - rank(y.v.value)) || (x.i - y.i))
            .map(x => x.v);
        }
        return { name, values };
      })
      .filter(d => d.values.length >= 2);
  },

  /** Sheet-derived content of a card (everything but id, question, answer). */
  _content(data) {
    return {
      extras: data.extras || [],
      facets: data.facets || {},
      type: data.type,
      family: data.family,
      components: data.components,
      items: data.items,
      paradigm: data.paradigm
    };
  },

  /** Whether a stored card's content differs from `content` (facet arrays compared sorted). */
  _changed(existing, content) {
    if (!existing.facets) return true; // legacy card: rewrite with facets
    const key = (c) => {
      const facets = {};
      for (const dim of Object.keys(c.facets).sort()) facets[dim] = [...c.facets[dim]].sort();
      return JSON.stringify({ ...c, facets });
    };
    const current = { ...this._content(existing), extras: CardExtras.forCard(existing) };
    return key(current) !== key(content);
  },

  /** Card ID of a CardData: grouped cards use their `idKey`. */
  _idOf(deckId, data) {
    const key = data.idKey || data;
    return generateCardId(deckId, key.question, key.answer);
  },

  getById(id) {
    const cards = this.getAll();
    return cards.find(c => c.id === id) || null;
  },

  async create(card) {
    const cards = this.getAll();
    const id = await this._idOf(card.deckId, card);
    const content = this._content(card);

    // Check if card already exists
    const existing = cards.find(c => c.id === id);
    if (existing) {
      // Unarchive if it was archived, and update content if it changed
      if (existing.isArchived || this._changed(existing, content)) {
        return this.update(id, { isArchived: false, ...content, example: undefined, categories: undefined });
      }
      return existing;
    }

    const newCard = {
      id,
      deckId: card.deckId,
      question: card.question.trim(),
      answer: card.answer.trim(),
      ...content,
      isArchived: false,
      createdAt: new Date().toISOString()
    };
    cards.push(newCard);
    Storage.set(STORAGE_KEYS.CARDS, cards);
    return newCard;
  },

  update(id, updates) {
    const cards = this.getAll();
    const index = cards.findIndex(c => c.id === id);
    if (index === -1) return null;

    cards[index] = { ...cards[index], ...updates };
    Storage.set(STORAGE_KEYS.CARDS, cards);
    return cards[index];
  },

  archive(id) {
    return this.update(id, { isArchived: true });
  },

  archiveByDeck(deckId) {
    const cards = this.getAll();
    const updated = cards.map(c => 
      c.deckId === deckId ? { ...c, isArchived: true } : c
    );
    Storage.set(STORAGE_KEYS.CARDS, updated);
  },

  delete(id) {
    const cards = this.getAll();
    const filtered = cards.filter(c => c.id !== id);
    Storage.set(STORAGE_KEYS.CARDS, filtered);
  },

  /**
   * Bulk create/update cards (for sync)
   * @param {string} deckId - Deck ID
   * @param {Array} cardData - CardData objects ({question, answer, extras, facets, type, …, idKey?})
   * @returns {Promise<{created: number, updated: number, archived: number}>}
   */
  async syncCards(deckId, cardData) {
    const existingCards = this.getByDeck(deckId, true);
    const newCardIds = new Set();
    let created = 0;
    let updated = 0;

    // Create or update cards from spreadsheet
    for (const data of cardData) {
      const id = await this._idOf(deckId, data);
      newCardIds.add(id);

      const existing = existingCards.find(c => c.id === id);
      if (existing) {
        const content = this._content(data);
        // Update if archived, or if any sheet-derived content changed
        if (existing.isArchived || this._changed(existing, content)) {
          // A grouped card's text is the join of its items, so it follows them.
          const text = data.idKey ? { question: data.question.trim(), answer: data.answer.trim() } : {};
          this.update(id, {
            isArchived: false,
            ...text,
            ...content,
            example: undefined, // legacy field, superseded by extras
            categories: undefined // legacy field, superseded by facets
          });
          updated++;
        }
      } else {
        await this.create({ deckId, ...data });
        created++;
      }
    }

    // Archive cards that are no longer in spreadsheet
    let archived = 0;
    for (const card of existingCards) {
      if (!newCardIds.has(card.id) && !card.isArchived) {
        this.archive(card.id);
        archived++;
      }
    }

    return { created, updated, archived };
  }
};

/**
 * Review Event operations
 */
const ReviewStorage = {
  // Parsed-log cache keyed on the raw string, so stats over many cards don't
  // re-parse the whole log for each card. Writes go through set() below.
  _raw: undefined,
  _cache: [],
  _byCard: null,

  getAll() {
    let raw = null;
    try { raw = localStorage.getItem(STORAGE_KEYS.REVIEWS); } catch (e) { /* fall through */ }
    if (raw === this._raw) return this._cache;
    this._raw = raw;
    this._byCard = null;
    try {
      this._cache = raw ? JSON.parse(raw) : [];
    } catch (e) {
      console.error('ReviewStorage parse error:', e);
      this._cache = [];
    }
    return this._cache;
  },

  _save(reviews) {
    Storage.set(STORAGE_KEYS.REVIEWS, reviews);
  },

  getById(id) {
    return this.getAll().find(r => r.id === id) || null;
  },

  /** Patch one event (used to change a grade from the session). */
  update(id, patch) {
    const reviews = [...this.getAll()];
    const i = reviews.findIndex(r => r.id === id);
    if (i === -1) return null;
    reviews[i] = { ...reviews[i], ...patch };
    this._save(reviews);
    return reviews[i];
  },

  delete(id) {
    this._save(this.getAll().filter(r => r.id !== id));
  },

  getByCard(cardId) {
    const reviews = this.getAll();
    if (!this._byCard) {
      const index = new Map();
      for (const r of reviews) {
        if (!index.has(r.cardId)) index.set(r.cardId, []);
        index.get(r.cardId).push(r);
      }
      this._byCard = index;
    }
    return [...(this._byCard.get(cardId) || [])];
  },

  getByDeck(deckId) {
    const reviews = this.getAll();
    return reviews.filter(r => r.deckId === deckId);
  },

  create(review) {
    const reviews = [...this.getAll()];
    const newReview = {
      id: generateId('rev'),
      cardId: review.cardId,
      deckId: review.deckId,
      startedAt: review.startedAt,
      answeredAt: review.answeredAt || new Date().toISOString(),
      durationMs: review.durationMs,
      outcome: review.outcome, // 'correct' or 'incorrect'
      direction: review.direction || 'forward'
    };
    if (review.thinkMs != null) newReview.thinkMs = review.thinkMs;
    reviews.push(newReview);
    this._save(reviews);
    return newReview;
  },

  /**
   * Get statistics for a specific card
   * @param {string} cardId - Card ID
   * @param {'forward'|'reverse'} direction - which memory; events without a direction are forward
   * @returns {Object} Card statistics
   */
  getCardStats(cardId, direction = 'forward') {
    const reviews = this.getByCard(cardId).filter(r => (r.direction || 'forward') === direction);
    const settings = SettingsStorage.get();

    if (reviews.length === 0) {
      return {
        totalReviews: 0,
        correct: 0,
        incorrect: 0,
        lastSeenAt: null,
        lastReviewedAt: null,
        avgDurationMs: 0,
        avgThinkMs: null,
        lastThinkMs: null,
        fastStreak: 0,
        streak: 0,
        stability: settings.initialStability
      };
    }

    const correct = reviews.filter(r => r.outcome === 'correct').length;
    const incorrect = reviews.length - correct;
    const sorted = [...reviews].sort(
      (a, b) => new Date(b.answeredAt) - new Date(a.answeredAt)
    );
    const lastSeenAt = new Date(sorted[0].answeredAt).getTime();
    const avgDurationMs = reviews.reduce((sum, r) => sum + r.durationMs, 0) / reviews.length;

    let streak = 0;
    for (const review of sorted) {
      if (review.outcome === 'correct') streak++;
      else break;
    }

    const stability = Scheduler.calculateStability(reviews, settings);

    const timed = reviews.filter(r => typeof r.thinkMs === 'number');
    const avgThinkMs = timed.length
      ? Math.round(timed.reduce((sum, r) => sum + r.thinkMs, 0) / timed.length)
      : null;
    const lastThinkMs = typeof sorted[0].thinkMs === 'number' ? sorted[0].thinkMs : null;
    let fastStreak = 0;
    for (const review of sorted) {
      if (review.outcome === 'correct' && typeof review.thinkMs === 'number' &&
          review.thinkMs <= settings.fastThresholdSec * 1000) fastStreak++;
      else break;
    }

    return {
      totalReviews: reviews.length,
      correct,
      incorrect,
      lastSeenAt,
      lastReviewedAt: lastSeenAt,
      avgDurationMs: Math.round(avgDurationMs),
      avgThinkMs,
      lastThinkMs,
      fastStreak,
      streak,
      stability
    };
  },

  /**
   * Get global statistics for a deck
   * @param {string} deckId - Deck ID
   * @returns {Object} Deck statistics
   */
  getDeckStats(deckId) {
    const reviews = this.getByDeck(deckId);
    const cards = CardStorage.getByDeck(deckId);
    
    if (reviews.length === 0) {
      return {
        totalReviews: 0,
        totalCards: cards.length,
        cardsStudied: 0,
        correctRate: 0,
        avgDurationMs: 0
      };
    }

    const correct = reviews.filter(r => r.outcome === 'correct').length;
    const cardsStudied = new Set(reviews.map(r => r.cardId)).size;
    const avgDurationMs = reviews.reduce((sum, r) => sum + r.durationMs, 0) / reviews.length;

    return {
      totalReviews: reviews.length,
      totalCards: cards.length,
      cardsStudied,
      correctRate: Math.round((correct / reviews.length) * 100),
      avgDurationMs: Math.round(avgDurationMs)
    };
  }
};

/**
 * Settings operations
 */
const SettingsStorage = {
  get() {
    // Merge so settings added after a user first saved still get their defaults.
    return { ...DEFAULT_SETTINGS, ...Storage.get(STORAGE_KEYS.SETTINGS, {}) };
  },

  update(updates) {
    const settings = this.get();
    const newSettings = { ...settings, ...updates };
    Storage.set(STORAGE_KEYS.SETTINGS, newSettings);
    return newSettings;
  },

  reset() {
    Storage.set(STORAGE_KEYS.SETTINGS, { ...DEFAULT_SETTINGS });
    return { ...DEFAULT_SETTINGS };
  }
};

/**
 * Personal mnemonics, local to this browser (never written to the sheet, so
 * people sharing a sheet don't see each other's). Keyed by the question text
 * rather than the card id so they survive edits to the answer in the sheet;
 * when two cards of a deck share a question, the answer is added to the key.
 * A grouped card (`items`) is keyed by its ID instead (`deckId|group|id`),
 * since its question is the join of its forms and changes when one joins.
 */
const MnemonicStorage = {
  _all() {
    return Storage.get(STORAGE_KEYS.MNEMONICS, {});
  },

  key(card) {
    // A grouped card's question grows as forms join; its ID doesn't.
    if (Array.isArray(card.items)) return `${card.deckId}|group|${card.id}`;
    const q = TextMatch.canon(card.question);
    const dup = CardStorage.getByDeck(card.deckId)
      .some(c => c.id !== card.id && TextMatch.canon(c.question) === q);
    return dup
      ? `${card.deckId}|${q}|${TextMatch.canon(card.answer)}`
      : `${card.deckId}|${q}`;
  },

  get(card) {
    if (!card) return '';
    return this._all()[this.key(card)] || '';
  },

  /** Save; an empty text removes the mnemonic. */
  set(card, text) {
    const all = this._all();
    const k = this.key(card);
    const t = String(text || '').trim();
    if (t) all[k] = t; else delete all[k];
    Storage.set(STORAGE_KEYS.MNEMONICS, all);
  }
};

// Export for use in other modules
window.Storage = Storage;
window.DeckStorage = DeckStorage;
window.CardStorage = CardStorage;
window.PickerFilters = PickerFilters;
window.ReviewStorage = ReviewStorage;
window.SettingsStorage = SettingsStorage;
window.MnemonicStorage = MnemonicStorage;
window.generateId = generateId;
window.generateCardId = generateCardId;

