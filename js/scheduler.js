/**
 * Scheduler Module - Spaced Repetition Algorithm
 * Implements priority-based card selection with tunable parameters
 */

const Scheduler = {

  /**
   * Fold a card's review events into a final stability value.
   * Sorts defensively by answeredAt, then applies S *= a on correct,
   * S *= b on incorrect, clamping to minStability.
   *
   * @param {Array<{outcome: string, answeredAt: string}>} reviews
   * @param {Object} settings - Must include successMultiplier, failureMultiplier, initialStability, minStability
   * @returns {number} final stability in days
   */
  /**
   * Multiplier applied to S for one correct review, modulated by think time:
   * fast (≤ fastThresholdSec) earns fastBonus, slow (≥ slowThresholdSec) gets
   * slowPenalty but never drops below 1. No thinkMs (older events) = plain a.
   */
  successFactor(review, settings) {
    const a = settings.successMultiplier;
    const t = review.thinkMs;
    if (typeof t !== 'number') return a;
    const fast = settings.fastThresholdSec, slow = settings.slowThresholdSec;
    if (fast != null && t <= fast * 1000) return a * (settings.fastBonus != null ? settings.fastBonus : 1);
    if (slow != null && t >= slow * 1000) return Math.max(1, a * (settings.slowPenalty != null ? settings.slowPenalty : 1));
    return a;
  },

  calculateStability(reviews, settings) {
    const b = settings.failureMultiplier;
    const floor = settings.minStability;
    let S = settings.initialStability;

    const sorted = [...reviews].sort(
      (x, y) => new Date(x.answeredAt) - new Date(y.answeredAt)
    );

    for (const r of sorted) {
      S = Math.max(floor, S * (r.outcome === 'correct' ? this.successFactor(r, settings) : b));
    }
    return S;
  },

  /**
   * Predicted recall probability using R(t) = exp(-t/S).
   * Returns 0 for never-reviewed cards (so they rank as maximally due).
   *
   * @param {number} stability - days
   * @param {number|null} lastReviewedAt - epoch ms, or null for never-reviewed
   * @param {number} now - epoch ms
   * @returns {number} R in [0, 1]
   */
  calculateRetrievability(stability, lastReviewedAt, now) {
    if (lastReviewedAt === null || lastReviewedAt === undefined) return 0;
    const days = (now - lastReviewedAt) / 86400000;
    return Math.exp(-days / stability);
  },

  _weightedSample(items, weights) {
    if (items.length === 0) return null;
    let total = 0;
    for (const w of weights) total += w;
    if (total <= 0) return null;

    let r = Math.random() * total;
    for (let i = 0; i < items.length; i++) {
      r -= weights[i];
      if (r <= 0) return items[i];
    }
    return items[items.length - 1];
  },

  pickNextCard(deckId, opts = {}) {
    const settings = SettingsStorage.get();
    const alpha = opts.alpha != null ? opts.alpha : (settings.pickerAlpha != null ? settings.pickerAlpha : 1.0);
    const now = Date.now();

    // opts.categories: array of tab gids to restrict to; null/undefined = all.
    // opts.cardIds: restrict to these cards; opts.excludeCardIds: skip these.
    // opts.direction: which memory ('forward' default, or 'reverse').
    let cards = CardStorage.getByDeckAndCategories(deckId, opts.categories);
    if (opts.cardIds) {
      const only = new Set(opts.cardIds);
      cards = cards.filter(c => only.has(c.id));
    }
    const skip = new Set(opts.excludeCardIds || []);
    const direction = opts.direction || 'forward';
    const eligible = [];
    const weights = [];

    for (const card of cards) {
      if (opts.excludeCardId && card.id === opts.excludeCardId) continue;
      if (skip.has(card.id)) continue;
      const stats = ReviewStorage.getCardStats(card.id, direction);
      const isNew = stats.totalReviews === 0;
      if (opts.excludeNew && isNew) continue;

      const R = isNew ? 0 : this.calculateRetrievability(stats.stability, stats.lastReviewedAt, now);
      const weight = Math.pow(Math.max(0, 1 - R), alpha);
      eligible.push(card);
      weights.push(weight);
    }

    return this._weightedSample(eligible, weights);
  },

  /**
   * Cards whose predicted recall is below the given threshold.
   * Default 0.5 means "50% or worse chance of recall right now."
   */
  getUrgentCards(deckId, maxRetrievability = 0.5) {
    const cards = CardStorage.getByDeck(deckId);
    const now = Date.now();
    return cards
      .map(card => {
        const stats = ReviewStorage.getCardStats(card.id);
        const R = stats.totalReviews === 0 ? 0
          : this.calculateRetrievability(stats.stability, stats.lastReviewedAt, now);
        return { card, stats, R };
      })
      .filter(x => x.R < maxRetrievability)
      .sort((a, b) => a.R - b.R);
  },

  /** Current recall probability of a card in a direction (0 when never reviewed). */
  retrievabilityOf(cardId, direction = 'forward', now = Date.now()) {
    const stats = ReviewStorage.getCardStats(cardId, direction);
    if (stats.totalReviews === 0) return 0;
    return this.calculateRetrievability(stats.stability, stats.lastReviewedAt, now);
  },

  /**
   * Cards to review in a direction: `due` = already reviewed with R below
   * the threshold, `fresh` = never reviewed in that direction.
   */
  dueCounts(deckId, direction = 'forward', threshold = 0.7) {
    const now = Date.now();
    let due = 0, fresh = 0;
    for (const card of CardStorage.getByDeck(deckId)) {
      const stats = ReviewStorage.getCardStats(card.id, direction);
      if (stats.totalReviews === 0) { fresh++; continue; }
      if (this.calculateRetrievability(stats.stability, stats.lastReviewedAt, now) < threshold) due++;
    }
    return { due, fresh };
  },

  /**
   * "Mastered" = stability has grown to at least 60 days with ≥ 3 reviews.
   */
  getMasteredCards(deckId) {
    const cards = CardStorage.getByDeck(deckId);
    return cards
      .map(card => ({ card, stats: ReviewStorage.getCardStats(card.id) }))
      .filter(x => x.stats.totalReviews >= 3 && x.stats.stability >= 60);
  },

  /**
   * Summarize learning state: new / learning / mastered counts.
   */
  getProgress(deckId) {
    const cards = CardStorage.getByDeck(deckId);
    let newCount = 0, learningCount = 0, masteredCount = 0;

    for (const card of cards) {
      const stats = ReviewStorage.getCardStats(card.id);
      if (stats.totalReviews === 0) newCount++;
      else if (stats.totalReviews >= 3 && stats.stability >= 60) masteredCount++;
      else learningCount++;
    }

    return {
      total: cards.length,
      new: newCount,
      learning: learningCount,
      mastered: masteredCount,
      percentMastered: cards.length > 0 ? Math.round((masteredCount / cards.length) * 100) : 0
    };
  }
};

// Export for use in other modules
window.Scheduler = Scheduler;

