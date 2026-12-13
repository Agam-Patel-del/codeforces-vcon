/**
 * CPU-heavy tasks. Executed inside the background Worker (cfWorker.js) in the
 * extension, or directly on the calling thread as a fallback.
 */
import { applyTransform } from '../api/transforms.js';
import {
  precomputeSeedsFromHistogram,
  histogramWithDefault,
  calculatePredictedDeltaFromSeeds,
  calculatePerformanceRatingFromSeeds
} from '../utils/ratingCalculator.js';

const SEED_CACHE_LIMIT = 24;
const seedCache = new Map(); // `${cacheKey}|${defaultRating}` -> Float64Array

function getSeeds(summary, defaultRating, cacheKey) {
  const key = cacheKey != null ? `${cacheKey}|${defaultRating}` : null;
  if (key && seedCache.has(key)) {
    const seeds = seedCache.get(key);
    seedCache.delete(key);
    seedCache.set(key, seeds); // refresh LRU position
    return seeds;
  }
  const seeds = precomputeSeedsFromHistogram(histogramWithDefault(summary, defaultRating));
  if (key) {
    seedCache.set(key, seeds);
    if (seedCache.size > SEED_CACHE_LIMIT) {
      seedCache.delete(seedCache.keys().next().value);
    }
  }
  return seeds;
}

let textDecoder = null;

/**
 * Decode + parse a Codeforces API response body and apply a named transform.
 * Returns { status, comment, result } (result only when status === 'OK').
 */
function parseApi({ buffer, text, transform }) {
  let raw = text;
  if (raw == null) {
    if (!textDecoder) textDecoder = new TextDecoder('utf-8');
    raw = textDecoder.decode(buffer);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return { status: 'INVALID_JSON' };
  }
  if (!data || data.status !== 'OK') {
    return { status: data ? data.status : 'INVALID_JSON', comment: data ? data.comment : undefined };
  }
  return { status: 'OK', result: applyTransform(transform, data.result) };
}

/**
 * Predicted delta / performance for one virtual result.
 * internalUserRating null => performance only.
 */
function ratingCompute({ summary, defaultRating, internalUserRating, rank, cacheKey }) {
  const seeds = getSeeds(summary, defaultRating, cacheKey);
  const adjustment = (summary.adjustments && summary.adjustments[defaultRating]) || 0;
  if (internalUserRating == null) {
    return { performanceRating: calculatePerformanceRatingFromSeeds(seeds, rank, adjustment) };
  }
  return calculatePredictedDeltaFromSeeds(seeds, internalUserRating, rank, adjustment);
}

const TASKS = { parseApi, ratingCompute };

function runTask(op, payload) {
  const fn = TASKS[op];
  if (!fn) throw new Error(`Unknown worker task: ${op}`);
  return fn(payload);
}

export { runTask, parseApi, ratingCompute };
