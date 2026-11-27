/**
 * Text matching helpers — normalization for search, typed-answer checking
 * and look-alike detection. Pure functions, no storage access.
 */

const TextMatch = {

  /** Lowercase, ligatures expanded, accents stripped unless accents === false. */
  fold(s, { accents = true } = {}) {
    let out = String(s == null ? '' : s).toLowerCase()
      .replace(/œ/g, 'oe').replace(/æ/g, 'ae')
      .replace(/[’‘`´]/g, "'");
    if (accents) out = out.normalize('NFD').replace(/\p{M}/gu, '');
    return out.normalize('NFC');
  },

  /** Key for search: folded, hyphens and punctuation dropped, spaces collapsed. */
  searchKey(s) {
    return this.fold(s)
      .replace(/-/g, '')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  },

  /**
   * Split an expected answer into its variants (any one is enough):
   * newline, `;`, ` ou `, spaced ` / `. Separators inside parentheses don't count.
   */
  variants(expected) {
    return this._splitOutsideParens(String(expected == null ? '' : expected), /\r?\n|;|\s+ou\s+|\s+\/\s+/iy)
      .map(v => v.trim())
      .filter(v => v.replace(/[^\p{L}\p{N}]/gu, '').length > 0);
  },

  /** Split `s` wherever the sticky regex `sep` matches at paren depth 0. */
  _splitOutsideParens(s, sep) {
    const parts = [];
    let depth = 0, start = 0, i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      if (depth === 0) {
        sep.lastIndex = i;
        const m = sep.exec(s);
        if (m && m[0].length > 0) {
          parts.push(s.slice(start, i));
          i += m[0].length;
          start = i;
          continue;
        }
      }
      i++;
    }
    parts.push(s.slice(start));
    return parts;
  },

  /**
   * Everything accepted for a cell: each variant, plus the comma-separated
   * pieces of a variant (synonym lists like "idée, pensée"), outside parentheses.
   */
  candidates(expected) {
    const out = [];
    for (const v of this.variants(expected)) {
      out.push(v);
      const pieces = this._splitOutsideParens(v, /,/y).map(p => p.trim()).filter(Boolean);
      if (pieces.length > 1) out.push(...pieces);
    }
    return out;
  },

  /**
   * Every accepted spelling of one variant: each parenthesized group is
   * optional, and a glued "a/b" token means "a" or "b".
   */
  forms(variant) {
    let forms = [String(variant)];
    // Optional parenthesized groups (innermost first, at most 3 groups).
    for (let i = 0; i < 3; i++) {
      const next = [];
      let changed = false;
      for (const f of forms) {
        const m = f.match(/\(([^()]*)\)/);
        if (!m) { next.push(f); continue; }
        changed = true;
        next.push(f.slice(0, m.index) + m[1] + f.slice(m.index + m[0].length));
        next.push(f.slice(0, m.index) + ' ' + f.slice(m.index + m[0].length));
      }
      forms = next;
      if (!changed) break;
    }
    // Strip any leftover parentheses beyond the limit.
    forms = forms.map(f => f.replace(/[()]/g, ' '));
    // Glued slash alternation, token by token.
    const out = [];
    for (const f of forms) {
      let acc = [''];
      for (const tok of f.split(/(\s+)/)) {
        const alts = /\S\/\S/.test(tok) ? tok.split('/') : [tok];
        const nextAcc = [];
        for (const a of acc) for (const alt of alts) nextAcc.push(a + alt);
        acc = nextAcc.slice(0, 16);
      }
      out.push(...acc);
    }
    return [...new Set(out)];
  },

  /** Comparison key: folded, leading French article dropped, only letters/digits kept. */
  canon(s, { accents = true } = {}) {
    let f = this.fold(s, { accents }).trim()
      .replace(/^(le|la|les|un|une|des)\s+/, '')
      .replace(/^l'\s*/, '');
    return f.replace(/[^\p{L}\p{N}]/gu, '');
  },

  /** Optimal-string-alignment Damerau-Levenshtein distance. */
  distance(a, b) {
    a = String(a); b = String(b);
    const n = a.length, m = b.length;
    if (!n) return m;
    if (!m) return n;
    const d = [];
    for (let i = 0; i <= n; i++) { d.push(new Array(m + 1).fill(0)); d[i][0] = i; }
    for (let j = 0; j <= m; j++) d[0][j] = j;
    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
        }
      }
    }
    return d[n][m];
  },

  /**
   * Check a typed answer against the expected cell.
   * @returns {{correct: boolean, closest: string}} closest = the variant to show
   */
  check(typed, expected, { accents = true } = {}) {
    const t = this.canon(typed, { accents });
    const vars = this.candidates(expected);
    if (vars.length === 0) vars.push(String(expected || ''));
    let best = { dist: Infinity, variant: vars[0] };
    for (const v of vars) {
      for (const f of this.forms(v)) {
        const c = this.canon(f, { accents });
        if (!c) continue;
        if (t && c === t) return { correct: true, closest: v };
        const dist = this.distance(t, c);
        if (dist < best.dist) best = { dist, variant: v };
      }
    }
    return { correct: false, closest: best.variant };
  },

  /**
   * Character diff of typed vs target (case-insensitive, LCS-based).
   * kind: 'same' (in both), 'extra' (typed only), 'missing' (target only).
   */
  diff(typed, target) {
    const a = [...String(typed || '')], b = [...String(target || '')];
    const la = a.map(c => this.fold(c)), lb = b.map(c => this.fold(c));
    const n = a.length, m = b.length;
    const L = [];
    for (let i = 0; i <= n; i++) L.push(new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        L[i][j] = la[i] === lb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
      }
    }
    const out = [];
    const push = (t, kind) => {
      const last = out[out.length - 1];
      if (last && last.kind === kind) last.t += t; else out.push({ t, kind });
    };
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (la[i] === lb[j]) { push(b[j], 'same'); i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) { push(a[i], 'extra'); i++; }
      else { push(b[j], 'missing'); j++; }
    }
    while (i < n) push(a[i++], 'extra');
    while (j < m) push(b[j++], 'missing');
    return out;
  }
};

window.TextMatch = TextMatch;
