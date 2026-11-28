/**
 * Look-alike words ("ivvit" vs "iviit"): cards whose answer (column B, the
 * learned word) differs by a single edit are studied side by side.
 */

const Pairs = {
  MIN_LENGTH: 4,

  /** Comparison key of a card: first variant of the answer, parentheses dropped. */
  key(card) {
    const first = TextMatch.variants(card.answer)[0] || card.answer || '';
    return TextMatch.fold(first.replace(/\([^)]*\)/g, ' ')).replace(/[^\p{L}\p{N}]/gu, '');
  },

  /**
   * Map of cardId → ids of its look-alikes (Damerau distance exactly 1,
   * both keys at least MIN_LENGTH long). Only plain word cards take part:
   * grouped cards (`items`) and `forme`/`phrase` cards are skipped (free
   * `#Type` values such as `verbe` only filter, so those cards take part).
   * @param {Array} cards
   * @returns {Map<string, string[]>}
   */
  neighbors(cards) {
    const keyed = cards
      .filter(c => !c.items && c.type !== 'forme' && c.type !== 'phrase')
      .map(c => ({ id: c.id, k: this.key(c) }))
      .filter(x => x.k.length >= this.MIN_LENGTH);
    const map = new Map();
    for (let i = 0; i < keyed.length; i++) {
      for (let j = i + 1; j < keyed.length; j++) {
        const a = keyed[i], b = keyed[j];
        if (a.k === b.k || Math.abs(a.k.length - b.k.length) > 1) continue;
        if (TextMatch.distance(a.k, b.k) !== 1) continue;
        if (!map.has(a.id)) map.set(a.id, []);
        if (!map.has(b.id)) map.set(b.id, []);
        map.get(a.id).push(b.id);
        map.get(b.id).push(a.id);
      }
    }
    return map;
  },

  /**
   * The partner to show with `cardId`: among its eligible neighbors, the one
   * with the lowest recall. Null when none is eligible.
   * @param {string} cardId
   * @param {Map<string,string[]>} map
   * @param {(id:string)=>boolean} isEligible
   * @param {(id:string)=>number} recallOf
   * @returns {string|null}
   */
  pickPartner(cardId, map, isEligible, recallOf) {
    const ids = (map.get(cardId) || []).filter(isEligible);
    if (ids.length === 0) return null;
    let best = ids[0], bestR = recallOf(ids[0]);
    for (const id of ids.slice(1)) {
      const r = recallOf(id);
      if (r < bestR) { best = id; bestR = r; }
    }
    return best;
  }
};

window.Pairs = Pairs;
