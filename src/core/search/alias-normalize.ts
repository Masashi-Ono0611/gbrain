/**
 * T3 — alias normalization (retrieval-maxpool incident, alias layer).
 *
 * ONE normalizer shared by the WRITE path (ingest projects frontmatter
 * `aliases:` into page_aliases) and the READ path (search matches the query
 * against page_aliases). If the two sides normalized differently — one
 * lowercases, the other also collapses whitespace — stored aliases would
 * silently never match queries, and there'd be no error to notice. Same
 * single-source-of-truth posture as cjk.ts / escapeLikePattern.
 *
 * Normalization (deliberately aggressive + deterministic):
 *   - Unicode NFKC (so 明堂 and full/half-width variants converge)
 *   - lowercase
 *   - strip leading/trailing whitespace
 *   - collapse internal whitespace runs to a single space
 *   - drop surrounding quotes/brackets the YAML parser may leave
 *
 * Returns '' for input that normalizes to empty — callers MUST skip empty
 * aliases (an empty alias would match empty/whitespace queries).
 */

export function normalizeAlias(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s ]+/g, ' ')
    .trim()
    // strip a single layer of wrapping quotes/brackets left by loose YAML
    .replace(/^["'`\[(]+/, '')
    .replace(/["'`\])]+$/, '')
    .trim();
}

/** Display names for a frontmatter rewrite. An explicit list already defines its own name boundaries. */
export function aliasNames(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((name): name is string => typeof name === 'string');
  if (typeof value !== 'string') return [];

  const names: string[] = [];
  const shortNames: string[] = [];
  // Join dotted suffixes and PhD. Other bare fields can be exact aliases in their own right.
  const spelling = /([^,\s][^,]*)(?:,\s*(?:ph\.?d\.?|m\.d\.?|(?:jr|sr|ii|iii|iv|esq|md|mba|cpa|inc|corp|co|ltd|llc|plc)\.)\s*(?=,|$))*/gi;
  for (const [full, first] of value.matchAll(spelling)) {
    names.push(full.trimEnd());
    if (full !== first) shortNames.push(first!.trimEnd());
  }
  // The scalar index already answered to the short spelling. A list indexes each entry whole.
  const indexed = new Set(names.map(normalizeAlias));
  for (const short of shortNames) {
    const key = normalizeAlias(short);
    if (key && !indexed.has(key)) {
      names.push(short);
      indexed.add(key);
    }
  }
  return names;
}

/**
 * Coerce a frontmatter `aliases:` value (which may be a scalar string, an
 * array, or absent/garbage) into a deduped list of normalized, non-empty
 * aliases. Used by the ingest projection AND the backfill walker so both
 * derive the same alias set from the same JSONB.
 */
export function normalizeAliasList(value: unknown): string[] {
  const out = new Set<string>();
  const push = (v: unknown) => {
    if (typeof v !== 'string') return;
    const n = normalizeAlias(v);
    if (n.length > 0) out.add(n);
  };
  if (Array.isArray(value)) {
    for (const v of value) push(v);
  } else if (typeof value === 'string') {
    // A scalar `aliases: Hall of Light` OR a comma-list `aliases: a, b`.
    if (value.includes(',')) value.split(',').forEach(push);
    else push(value);
  }
  return Array.from(out);
}
