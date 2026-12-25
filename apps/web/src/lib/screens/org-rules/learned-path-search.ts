/**
 * Search matching for learned paths: partial contains plus a small edit
 * distance budget per word, so typing "git" or "githb" keeps every domain
 * and key or app name that could be meant. All matches are kept.
 */

/** Fold case and accents so a mobile keyboard's `gît` still finds GitHub. */
export const foldSearchText = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();

const splitTokens = (text: string): string[] =>
  foldSearchText(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0);

const normalize = (text: string): string =>
  foldSearchText(text).trim().replace(/\s+/g, " ");

/** Standard Levenshtein distance between two strings. */
export const levenshteinDistance = (a: string, b: string): number => {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        (current[j - 1] ?? 0) + 1,
        (previous[j] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      );
    }
    previous = current;
  }
  return previous[b.length] ?? Math.max(a.length, b.length);
};

/** How many edits a query word may have and still count as a match. */
export const searchDistanceBudget = (word: string): number => {
  if (word.length <= 3) return 0;
  if (word.length <= 6) return 1;
  if (word.length <= 10) return 2;
  return 3;
};

const tokenMatches = (token: string, word: string): boolean => {
  if (token.includes(word)) return true;
  const budget = searchDistanceBudget(word);
  if (budget === 0) return false;
  if (Math.abs(token.length - word.length) > budget) return false;
  return levenshteinDistance(token, word) <= budget;
};

/**
 * Whether every word of `query` matches a token of `text` by partial contains
 * or by Levenshtein distance. An empty query matches everything.
 */
export const matchesLearnedSearch = (text: string, query: string): boolean => {
  const normalizedQuery = normalize(query);
  if (normalizedQuery === "") return true;
  const words = splitTokens(query);
  const normalized = normalize(text);
  if (words.length === 0) return normalized.includes(normalizedQuery);
  const tokens = new Set([...splitTokens(text), normalized]);
  const tokenList = [...tokens];
  return words.every((word) =>
    tokenList.some((token) => tokenMatches(token, word)),
  );
};
