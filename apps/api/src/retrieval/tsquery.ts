const STOPWORDS = new Set(
  'a about am an and any are as at be been but by can could did do does for from had has have how i if in into is it its me my of on or our should so that the their them then there these they this to was we were what when where which who why will with would you your job role position posting resume cv'.split(
    ' ',
  ),
);

/**
 * Build an OR query for Postgres full-text search from a natural-language
 * question. `websearch_to_tsquery` ANDs every word, so a full sentence
 * matches nothing; OR-ing the meaningful words and ranking by `ts_rank`
 * gives keyword recall for exact terms like "Terraform" or "SOC 2".
 *
 * Only [a-z0-9] tokens are emitted, so the result is always safe syntax.
 */
export function buildTsQuery(text: string): string | null {
  const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const terms = [...new Set(tokens.filter((t) => t.length > 1 && !STOPWORDS.has(t)))].slice(0, 24);
  return terms.length ? terms.join(' | ') : null;
}
