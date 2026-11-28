/**
 * Card Extras Module
 * Columns C and later of a sheet tab carry optional extras (syllabics, gloss, audio,
 * example, notes, image, or any labeled text). The header row names each
 * column's kind; a tab without headers keeps the legacy meaning: C = example.
 *
 * A card stores them as `extras: [{ kind, label, value }]`, in column order.
 */

const CardExtras = {

  // Header aliases per kind, compared after normalizeHeader().
  KINDS: {
    syllabic: ['syllabaire', 'syllabaires', 'syllabic', 'syllabics', 'syllabique', 'syllabiques', 'ᖃᓂᐅᔮᖅᐸᐃᑦ'],
    gloss: ['glose', 'gloses', 'gloss', 'glosses'],
    audio: ['audio', 'son', 'sound', 'pronunciation', 'prononciation'],
    example: ['example', 'examples', 'exemple', 'exemples'],
    notes: ['notes', 'note', 'remarque', 'remarques'],
    image: ['image', 'img', 'picture', 'photo'],
    // Structured-sheet metadata (not displayed as extras); `facet` is any `#…` header.
    of: ['de'],
    group: ['carte']
  },

  /** Lowercase, trimmed, accents stripped. */
  normalizeHeader(h) {
    return String(h || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
  },

  /** The kind a header names, or null when it isn't a known name. */
  kindForHeader(h) {
    if (String(h || '').trim().startsWith('#')) return 'facet';
    const n = CardExtras.normalizeHeader(h);
    if (!n) return null;
    for (const [kind, aliases] of Object.entries(CardExtras.KINDS)) {
      if (aliases.some(a => CardExtras.normalizeHeader(a) === n)) return kind;
    }
    return null;
  },

  /**
   * What each column holds. Indexes 0–1 (question, answer) are always null.
   * @param {string[]|null} headerRow - the header row, or null when the tab has none
   * @param {number} width - number of columns to describe
   * @returns {Array<{kind:string, label:string}|null>}
   */
  columnKinds(headerRow, width) {
    const cols = [];
    for (let i = 0; i < width; i++) {
      if (i < 2) { cols.push(null); continue; }
      if (!headerRow) {
        cols.push(i === 2 ? { kind: 'example', label: 'Example' } : null);
        continue;
      }
      const label = String(headerRow[i] || '').trim();
      const kind = CardExtras.kindForHeader(label);
      if (kind === 'facet') {
        const name = label.replace(/^#/, '').trim();
        cols.push(name ? { kind, label: name } : null); // a bare `#` is ignored
        continue;
      }
      if (i === 2) {
        cols.push({ kind: kind || 'example', label: label || 'Example' });
      } else if (kind) {
        cols.push({ kind, label });
      } else {
        cols.push(label ? { kind: 'text', label } : null);
      }
    }
    return cols;
  },

  /** Extras of one data row, in column order; empty cells are dropped. */
  fromRow(row, columns) {
    const extras = [];
    columns.forEach((col, i) => {
      if (!col || col.kind === 'facet' || col.kind === 'of' || col.kind === 'group') return;
      const value = String(row[i] || '').trim();
      if (value) extras.push({ kind: col.kind, label: col.label, value });
    });
    return extras;
  },

  /** The `#Type` column of `columnKinds` output (accents/case/spaces ignored), or null. */
  typeColumn(columns) {
    return columns.find(c => c && c.kind === 'facet' && CardExtras.normalizeHeader(c.label) === 'type') || null;
  },

  /** Split a facet cell on `;`, trimmed, empties dropped. */
  splitValues(cell) {
    return String(cell || '').split(';').map(v => v.trim()).filter(Boolean);
  },

  /** Structured metadata of one data row: facets, type, of (De), group (Carte). */
  metaFromRow(row, columns) {
    const facets = {};
    let of = '';
    let group = '';
    columns.forEach((col, i) => {
      if (!col) return;
      if (col.kind === 'facet') {
        const values = CardExtras.splitValues(row[i]);
        if (values.length) facets[col.label] = (facets[col.label] || []).concat(values);
      } else if (col.kind === 'of') of = String(row[i] || '').trim();
      else if (col.kind === 'group') group = String(row[i] || '').trim();
    });
    // An empty `#Type` cell means `mot`, also as a facet value (so the
    // picker's "mot" includes drafts).
    const typeCol = CardExtras.typeColumn(columns);
    if (typeCol && !facets[typeCol.label]) facets[typeCol.label] = ['mot'];
    const type = typeCol ? facets[typeCol.label][0].toLowerCase() : 'mot';
    return { facets, type, of, group };
  },

  /** A card's extras, falling back to the legacy `example` field. */
  forCard(card) {
    if (!card) return [];
    if (Array.isArray(card.extras)) return card.extras;
    if (card.example) return [{ kind: 'example', label: 'Example', value: card.example }];
    return [];
  },

  /** Append entries of `more` whose kind+label `target` doesn't have yet. */
  mergeInto(target, more) {
    const key = e => `${e.kind}\u0000${e.label}`;
    const have = new Set(target.map(key));
    for (const e of more || []) {
      if (!have.has(key(e))) {
        target.push(e);
        have.add(key(e));
      }
    }
    return target;
  },

  /**
   * What each side of the card shows in a study direction. Syllabics, gloss
   * and audio describe column B, so they follow it: on the answer side going
   * forward (A → B), on the question side in reverse (B → A). Notes, example,
   * images and other columns always stay on the answer side, as do the
   * structured-sheet fields: `formOf` (from `card.family`), `paradigm` and
   * `components`. A grouped card (`card.items`) also gets `lines` on both
   * sides: column A with its gloss, and column B (with syllabics); each line
   * has `audio`, `body` and `images` from its item's extras, placed by the
   * same rule (audio with column B, the rest on the answer side).
   * @returns {{front: Object, back: Object}} each {text, syllabic, gloss, audio,
   *   body, images, formOf, paradigm, components, lines}
   */
  faces(card, direction = 'forward') {
    const x = CardExtras.layout(card);
    const empty = { syllabic: [], gloss: [], audio: [], body: [], images: [], formOf: null, paradigm: null, components: null, lines: null };
    const bSide = { syllabic: x.syllabic, gloss: x.gloss, audio: x.audio };
    const rest = {
      body: x.body,
      images: x.images,
      formOf: card.family || null,
      paradigm: card.paradigm || null,
      components: card.components || null
    };
    const items = Array.isArray(card.items) ? card.items : null;
    // Each item's own extras: audio follows column B like the card-level
    // audio; notes, example, images and other columns stay on the answer side.
    const parts = items && items.map(i => CardExtras.layout({ extras: i.extras || [] }));
    const reverse = direction === 'reverse';
    const aLines = items && items.map((i, n) => ({
      text: i.question, gloss: i.gloss || null, syllabic: null,
      audio: [], body: reverse ? parts[n].body : [], images: reverse ? parts[n].images : []
    }));
    const bLines = items && items.map((i, n) => ({
      text: i.answer, gloss: null, syllabic: i.syllabic || null,
      audio: parts[n].audio, body: reverse ? [] : parts[n].body, images: reverse ? [] : parts[n].images
    }));
    if (reverse) {
      return {
        front: { ...empty, text: card.answer, ...bSide, lines: bLines },
        back: { ...empty, text: card.question, ...rest, lines: aLines }
      };
    }
    return {
      front: { ...empty, text: card.question, lines: aLines },
      back: { ...empty, text: card.answer, ...bSide, ...rest, lines: bLines }
    };
  },

  /** Expected typed answer: a string, or one string per item for a grouped card. */
  expected(card, direction = 'forward') {
    const key = direction === 'reverse' ? 'question' : 'answer';
    return Array.isArray(card.items) ? card.items.map(i => i[key]) : card[key];
  },

  /**
   * Check a typed answer with `TextMatch.check`. A grouped card takes one
   * string per item and returns {correct, parts}; correct only if every part is.
   */
  check(card, typed, direction = 'forward', opts = {}) {
    const expected = CardExtras.expected(card, direction);
    if (!Array.isArray(expected)) return TextMatch.check(typed || '', expected, opts);
    const list = Array.isArray(typed) ? typed : [];
    const parts = expected.map((e, i) => TextMatch.check(list[i] || '', e, opts));
    return { correct: parts.every(p => p.correct), parts };
  },

  /** Group a card's extras for display on the answer side. */
  layout(card) {
    const out = { syllabic: [], gloss: [], audio: [], body: [], images: [] };
    for (const e of CardExtras.forCard(card)) {
      if (e.kind === 'syllabic') out.syllabic.push(e.value);
      else if (e.kind === 'gloss') out.gloss.push(e.value);
      else if (e.kind === 'audio') out.audio.push(e.value);
      else if (e.kind === 'image') out.images.push(e.value);
      else out.body.push(e);
    }
    return out;
  }
};

window.CardExtras = CardExtras;
