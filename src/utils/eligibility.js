/**
 * Derives the rating range a contest was actually rated for from its own
 * results (the old ratings of everyone who received a rating change), so
 * division rules don't have to be guessed from the contest name.
 *
 * Codeforces cut-offs are multiples of 100, so participants are bucketed by
 * 100 and a boundary b counts as a cut-off when the bucket just inside it is
 * well populated while (almost) nobody is rated beyond it. A few people are
 * always rated just outside the announced range (their rating changed after
 * registration), which is why "almost": up to OUTSIDE_MAX_SHARE of the field.
 */

const BUCKET = 100;
// Real cut-offs have been 1400..2100; the search window stays clear of the
// newcomer spike at the bottom and of the thin natural tail at the top.
const LOWER_SEARCH = [1000, 2400];
const UPPER_SEARCH = [1000, 2400];

const RATED_RANGE_RULES = {
  minParticipants: 300, // rated participants with a previous rating
  outsideMaxShare: 0.03, // at most 3% of the field beyond the cut-off
  insideMinShare: 0.003, // bucket just inside holds >= 0.3% of the field
  insideMinCount: 3,
  minRatio: 5 // inside bucket >= 5x everyone beyond the cut-off
};

function bucketize(hist) {
  const buckets = new Map();
  let total = 0;
  for (const [rating, count] of hist) {
    const b = Math.floor(rating / BUCKET) * BUCKET;
    buckets.set(b, (buckets.get(b) || 0) + count);
    total += count;
  }
  return { buckets, total };
}

function isCutoff(inside, outside, total, rules) {
  return outside <= rules.outsideMaxShare * total &&
    inside >= rules.insideMinCount &&
    inside >= rules.insideMinShare * total &&
    inside >= rules.minRatio * outside;
}

/**
 * @param {{hist?: Array<[number, number]>, zeroCount?: number}} summary
 *   compact rating summary (see computeRatingSummary)
 * @returns {{min: number|null, max: number|null}|null}
 *   min: lowest rated rating (inclusive), max: rated below this (exclusive);
 *   null on a side means no limit. Returns null when there is not enough
 *   data to decide (the caller then falls back to name-based rules).
 */
function deriveRatedRange(summary, rules = RATED_RANGE_RULES) {
  if (!summary || !Array.isArray(summary.hist)) return null;
  const { buckets, total } = bucketize(summary.hist);
  if (total < rules.minParticipants) return null;

  const below = b => {
    let s = 0;
    for (const [k, c] of buckets) if (k < b) s += c;
    return s;
  };
  const atOrAbove = b => total - below(b);
  const bucket = b => buckets.get(b) || 0;

  // Upper cut-off: the lowest boundary with a sharp drop above it.
  let max = null;
  for (let b = UPPER_SEARCH[0]; b <= UPPER_SEARCH[1]; b += BUCKET) {
    if (isCutoff(bucket(b - BUCKET), atOrAbove(b), total, rules)) {
      max = b;
      break;
    }
  }

  // Lower cut-off: the highest boundary with a sharp drop below it. Rated
  // newcomers (old rating 0) mean the contest was open from the bottom.
  let min = null;
  if (!summary.zeroCount) {
    for (let b = LOWER_SEARCH[1]; b >= LOWER_SEARCH[0]; b -= BUCKET) {
      if (max !== null && b >= max) continue;
      if (isCutoff(bucket(b), below(b), total, rules)) {
        min = b;
        break;
      }
    }
  }

  return { min, max };
}

/** True when the rating falls inside the derived rated range. */
function isRatingInRange(rating, range) {
  if (!range) return true;
  const r = rating || 0;
  if (range.min !== null && r < range.min) return false;
  if (range.max !== null && r >= range.max) return false;
  return true;
}

/** Human-readable range, e.g. "1600–2099", "< 1600", ">= 2100". */
function formatRatedRange(range) {
  if (!range || (range.min === null && range.max === null)) return 'all ratings';
  if (range.min !== null && range.max !== null) return `${range.min}–${range.max - 1}`;
  if (range.max !== null) return `< ${range.max}`;
  return `>= ${range.min}`;
}

export { RATED_RANGE_RULES, deriveRatedRange, isRatingInRange, formatRatedRange };
