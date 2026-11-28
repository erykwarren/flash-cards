/**
 * Families Module
 * Turns parsed sheet rows ({question, answer, extras, facets, type, of, group})
 * into finished cards. A `forme` row's family is the row its `De` names (by
 * column-B text); a row with empty `De` is its own family. Rows of one family
 * sharing a `Carte` value become one grouped card. Rows without metadata come
 * out as today's cards: {question, answer, extras, facets, type}.
 */

const Families = {

  NUMBER_ORDER: ['S', 'D', 'DP', 'P'],

  /** `CASE.NUMBER` → {kase, number}; null unless exactly two non-empty tokens. */
  parseGloss(gloss) {
    const parts = String(gloss || '').trim().split('.');
    if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) return null;
    return { kase: parts[0].trim(), number: parts[1].trim() };
  },

  /** Key used to match a `De` reference against a column-B cell. */
  matchKey(text) {
    return TextMatch.searchKey(String(text || ''));
  },

  /** A word row: `#Type` neither `forme` nor `phrase` (free values count). */
  isWord(row) {
    return row.type !== 'forme' && row.type !== 'phrase';
  },

  _extra(row, kind) {
    const e = (row.extras || []).find(x => x.kind === kind);
    return e ? e.value : null;
  },

  /**
   * @param {Array} rows - parsed rows, in sheet order
   * @returns {Array} CardData
   */
  buildCards(rows) {
    const byKey = new Map(); // matchKey(answer) → row indexes, sheet order
    rows.forEach((r, i) => {
      const k = this.matchKey(r.answer);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(i);
    });
    // Candidates with the same key: prefer a word row (any type but
    // `forme`/`phrase`, so free values like `verbe` count), else the first.
    const resolve = (ref) => {
      const hits = byKey.get(this.matchKey(ref)) || [];
      if (hits.length === 0) return -1;
      const mot = hits.find(i => this.isWord(rows[i]));
      return mot !== undefined ? mot : hits[0];
    };

    // Family of each row: the base row's index (no chaining).
    const familyOf = rows.map((r, i) => {
      if (r.type !== 'forme' || !r.of) return i;
      const t = resolve(r.of);
      return t >= 0 && t !== i ? t : i;
    });
    const members = new Map(); // base index → member indexes
    familyOf.forEach((b, i) => {
      if (!members.has(b)) members.set(b, []);
      members.get(b).push(i);
    });

    // Groups: rows of one family with the same non-empty Carte (case and
    // accents ignored). A single row still makes a grouped card, so its ID
    // holds when more forms join later.
    const groups = new Map(); // `${base}\u0000${carte}` → indexes
    rows.forEach((r, i) => {
      if (!r.group) return;
      const k = `${familyOf[i]}\u0000${this.matchKey(r.group)}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(i);
    });
    const groupOf = new Map(); // row index → its group's indexes
    for (const idx of groups.values()) idx.forEach(i => groupOf.set(i, idx));

    const paradigms = new Map(); // base index → paradigm without highlight
    const paradigmFor = (base) => {
      if (!paradigms.has(base)) paradigms.set(base, this._paradigm(members.get(base).map(i => rows[i])));
      return paradigms.get(base);
    };
    const withParadigm = (card, base, highlightRows) => {
      if (members.get(base).length < 2) return card;
      const p = paradigmFor(base);
      if (!p) return card;
      const highlight = highlightRows
        .map(r => this.parseGloss(this._extra(r, 'gloss')))
        .filter(Boolean)
        .map(g => `${g.kase}.${g.number}`);
      const cells = {};
      for (const k of p.cases) cells[k] = { ...p.cells[k] };
      card.paradigm = { cases: [...p.cases], numbers: [...p.numbers], cells, highlight };
      return card;
    };

    const cards = [];
    const emitted = new Set();
    rows.forEach((r, i) => {
      const base = familyOf[i];
      const group = groupOf.get(i);
      if (group) {
        if (emitted.has(group)) return;
        emitted.add(group);
        const gRows = group.map(k => rows[k]);
        const items = gRows.map(x => ({
          question: x.question,
          answer: x.answer,
          gloss: this._extra(x, 'gloss'),
          syllabic: this._extra(x, 'syllabic'),
          // Audio, notes, example, image, other columns: shown per line.
          extras: (x.extras || []).filter(e => e.kind !== 'gloss' && e.kind !== 'syllabic')
        }));
        cards.push(withParadigm({
          question: items.map(x => x.question).join(' / '),
          answer: items.map(x => x.answer).join(' / '),
          extras: [],
          facets: this.unionFacets(gRows),
          type: 'forme',
          items,
          idKey: { question: rows[base].answer + '|group', answer: r.group }
        }, base, gRows));
        return;
      }

      const card = { question: r.question, answer: r.answer, extras: r.extras, facets: r.facets, type: r.type };
      if (base !== i) {
        card.family = { base: rows[base].answer, baseMeaning: rows[base].question, gloss: this._extra(r, 'gloss') };
      } else if (r.type === 'forme' && r.of) {
        // Unmatched reference: shown as plain text, no meaning, no paradigm.
        card.family = { base: r.of, baseMeaning: null, gloss: this._extra(r, 'gloss') };
      }
      if (r.type === 'phrase' && r.of) {
        card.components = r.of.split('+').map(s => s.trim()).filter(Boolean).map(text => {
          const t = resolve(text);
          return { text, meaning: t >= 0 ? rows[t].question : null };
        });
      }
      cards.push(withParadigm(card, base, [r]));
    });
    return cards;
  },

  /** {cases, numbers, cells} of a family's rows, or null when no gloss parses. */
  _paradigm(familyRows) {
    const cases = [];
    const numbers = new Set();
    const cells = {};
    for (const r of familyRows) {
      const g = this.parseGloss(this._extra(r, 'gloss'));
      if (!g) continue;
      if (!cells[g.kase]) { cells[g.kase] = {}; cases.push(g.kase); }
      if (!(g.number in cells[g.kase])) cells[g.kase][g.number] = r.answer;
      numbers.add(g.number);
    }
    if (cases.length === 0) return null;
    const known = this.NUMBER_ORDER.filter(n => numbers.has(n));
    const other = [...numbers].filter(n => !this.NUMBER_ORDER.includes(n));
    return { cases, numbers: known.concat(other), cells };
  },

  /** Per-dimension union of facet values, in first-appearance order. */
  unionFacets(rowsToMerge) {
    const out = {};
    for (const r of rowsToMerge) {
      for (const [dim, values] of Object.entries(r.facets || {})) {
        out[dim] = out[dim] || [];
        for (const v of values) if (!out[dim].includes(v)) out[dim].push(v);
      }
    }
    return out;
  }
};

window.Families = Families;
