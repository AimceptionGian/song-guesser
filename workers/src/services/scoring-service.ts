import type { GuessSubmission, ScoreResult } from '../types';

/**
 * Calculate which "bucket" a year falls into relative to sorted existing years.
 * Returns 0 if before the first, 1 if between first and second, etc.
 * Returns the index of the bucket.
 */
function getTimelineBucket(year: number, sortedYears: number[]): number {
  for (let i = 0; i < sortedYears.length; i++) {
    if (year < sortedYears[i]) return i;
  }
  return sortedYears.length;
}

// ─── Fuzzy answer matching ───
// Party-game-friendly: typos, missing accents, "&" vs "and", a missing leading
// article and version suffixes all count. Only a part of the name does not.

/** Cut version and feature notes: "- Remastered 2011", "- Radio Edit", "feat. X". */
function stripVersionNotes(s: string): string {
  return s
    .replace(/\s+-\s+[^-]*\b(remaster(ed)?|version|edit|mix|remix|live|mono|stereo|feat|from|single|soundtrack)\b.*$/i, '')
    .replace(/\s+(feat|ft)\.?\s.*$/i, '');
}

/** Lowercase, strip diacritics, punctuation and a leading article. */
function normalizeAnswer(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(the|a|an|der|die|das) (?=.)/, '');
}

/** The accepted spellings of a name: with and without its parentheticals. */
function answerVariants(s: string): string[] {
  const bare = s.replace(/\s*[([].*?[)\]]\s*/g, ' ');
  return [bare, s].map((v) => normalizeAnswer(stripVersionNotes(v))).filter(Boolean);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const curr = [i];
    for (let j = 1; j <= n; j++) {
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = curr;
  }
  return prev[n];
}

/**
 * True when the guess names the whole target: exact after normalization, or
 * within ~20% edit distance (typos).
 */
export function isCloseMatch(guess: string, target: string): boolean {
  const targets = answerVariants(target);
  return answerVariants(guess).some((g) =>
    targets.some((t) => {
      const allowed = Math.max(1, Math.floor(Math.max(g.length, t.length) * 0.2));
      return levenshtein(g, t) <= allowed;
    })
  );
}

/**
 * Artist match: multi-artist credits ("A, B") count when the guess matches the
 * full credit or any single listed artist; "X & The Y" also counts as "X".
 */
export function isArtistMatch(guess: string, correctArtist: string): boolean {
  const names = correctArtist
    .split(',')
    .flatMap((a) => [a, a.split(/\s+(?:&|\+|and)\s+(?=(?:the|his|her)\s)/i)[0]]);
  return [correctArtist, ...names].some((a) => isCloseMatch(guess, a));
}

/**
 * New 4×1 scoring system:
 * - 1 point: Artist correct
 * - 1 point: Title correct
 * - 1 point: Exact year correct
 * - 1 point: Correct timeline placement relative to player's existing cards
 *
 * existingYears: the actual years of all cards the player already placed
 *   (they all stay visible on the timeline, so they all anchor the buckets).
 * Total: 0–4 points per guess.
 */
export function calculateFullScore(
  submission: GuessSubmission,
  correctArtist: string,
  correctTitle: string,
  correctYear: number,
  existingYears: number[] = []
): ScoreResult {
  const artistCorrect = isArtistMatch(submission.guessedArtist, correctArtist);
  const titleCorrect = isCloseMatch(submission.guessedTitle, correctTitle);
  const yearExact = submission.guessedYear === correctYear;

  // Timeline placement: is guessedYear in the correct bucket?
  // An empty timeline has only one bucket, so the first card is always correct.
  let timelineCorrect = true;
  if (existingYears.length > 0) {
    const sortedExisting = [...existingYears].sort((a, b) => a - b);
    const correctBucket = getTimelineBucket(correctYear, sortedExisting);
    const guessedBucket = getTimelineBucket(submission.guessedYear, sortedExisting);
    timelineCorrect = correctBucket === guessedBucket;
  }

  const artistPoints = artistCorrect ? 1 : 0;
  const titlePoints = titleCorrect ? 1 : 0;
  const yearPoints = yearExact ? 1 : 0;
  const timelinePoints = timelineCorrect ? 1 : 0;

  return {
    points: artistPoints + titlePoints + yearPoints + timelinePoints,
    artistCorrect,
    titleCorrect,
    yearDiff: Math.abs(submission.guessedYear - correctYear),
    yearExact,
    timelineCorrect,
    breakdown: { artistPoints, titlePoints, yearPoints, timelinePoints },
  };
}