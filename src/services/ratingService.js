import * as api from '../api/codeforcesApi.js';
import { CodeforcesApiError } from '../api/codeforcesApi.js';
import * as storage from './storageService.js';
import { runInWorker } from '../workers/workerClient.js';
import {
  getInternalRating,
  getDisplayRating,
  DEFAULT_RATING_MODERN,
  DEFAULT_RATING_LEGACY
} from '../utils/ratingCalculator.js';

// June 10, 2020 rating system update timestamp
const MODERN_RATING_SYSTEM_TIMESTAMP = 1591747200;

// If a contest ended longer ago than this and still has no rating changes,
// it is treated as permanently unrated. Before that, "no changes yet" is
// considered pending and re-checked on a later sync.
const RATING_FINAL_GRACE_SECONDS = 3 * 24 * 3600;
const PENDING_RECHECK_MS = 10 * 60 * 1000;

// ---------------------------------------------------------------------------
// Rating history (memoized per handle for the session)
// ---------------------------------------------------------------------------
const historyMemo = new Map(); // handleKey -> history[]

async function getRatingHistory(handle) {
  const hk = storage.handleKey(handle);
  if (historyMemo.has(hk)) return historyMemo.get(hk);
  let history = await storage.getCachedRatingHistory(handle);
  if (!history) {
    history = await refreshRatingHistory(handle);
  }
  historyMemo.set(hk, history || []);
  return history || [];
}

async function refreshRatingHistory(handle) {
  const hk = storage.handleKey(handle);
  try {
    const history = await api.getUserRating(handle);
    await storage.setCachedRatingHistory(handle, history);
    historyMemo.set(hk, history);
    return history;
  } catch (e) {
    const cached = await storage.getCachedRatingHistory(handle);
    if (cached) historyMemo.set(hk, cached);
    return cached || [];
  }
}

async function getRatingAtTime(handle, timestamp) {
  const history = await getRatingHistory(handle);
  let latestRating = null;
  for (const entry of history) {
    if (entry.ratingUpdateTimeSeconds <= timestamp) {
      latestRating = entry.newRating;
    } else {
      break;
    }
  }
  if (latestRating !== null) return latestRating;

  // Initial displayed rating: 0 for modern system (since June 2020), 1500 for legacy
  return timestamp >= MODERN_RATING_SYSTEM_TIMESTAMP ? 0 : 1500;
}

async function getRatedContestCountAtTime(handle, timestamp) {
  const history = await getRatingHistory(handle);
  let count = 0;
  for (const entry of history) {
    if (entry.ratingUpdateTimeSeconds <= timestamp) {
      count++;
    } else {
      break;
    }
  }
  return count;
}

// ---------------------------------------------------------------------------
// Contest rating summaries (compact replacement for full ratingChanges)
// ---------------------------------------------------------------------------
const SUMMARY_MEMO_LIMIT = 64;
const summaryMemo = new Map(); // contestId -> { summary, pending, checkedAt }

function rememberSummary(contestId, entry) {
  summaryMemo.delete(contestId);
  summaryMemo.set(contestId, entry);
  if (summaryMemo.size > SUMMARY_MEMO_LIMIT) {
    summaryMemo.delete(summaryMemo.keys().next().value);
  }
}

function isFinalEmpty(contestEndTime) {
  if (!contestEndTime) return false;
  return Date.now() / 1000 - contestEndTime > RATING_FINAL_GRACE_SECONDS;
}

/**
 * Returns { summary, pending } for a contest.
 *  - summary: compact rating summary, or null when unavailable
 *  - pending: true when rating changes may still appear later (contest
 *    recently finished / not yet rated / request failed)
 */
async function fetchRatingSummary(contestId, { contestEndTime = null } = {}) {
  const memo = summaryMemo.get(contestId);
  if (memo && (!memo.pending || Date.now() - memo.checkedAt < PENDING_RECHECK_MS)) {
    return memo;
  }

  const cached = await storage.getCachedRatingSummary(contestId);
  if (cached && typeof cached === 'object' && Array.isArray(cached.hist)) {
    const entry = { summary: cached, pending: false, checkedAt: Date.now() };
    rememberSummary(contestId, entry);
    return entry;
  }

  let summary = null;
  let failed = false;
  try {
    summary = await api.getContestRatingSummary(contestId);
  } catch (e) {
    if (e instanceof CodeforcesApiError) {
      // e.g. rating changes unavailable for this contest => treat as empty
      summary = { count: 0, hasRealChanges: false, zeroCount: 0, hist: [], adjustments: {} };
    } else {
      failed = true;
    }
  }

  if (failed) {
    const entry = { summary: null, pending: true, checkedAt: Date.now() };
    rememberSummary(contestId, entry);
    return entry;
  }

  const final = summary.count > 0 || isFinalEmpty(contestEndTime);
  if (final) {
    await storage.setCachedRatingSummary(contestId, summary);
  }
  const entry = { summary, pending: !final, checkedAt: Date.now() };
  rememberSummary(contestId, entry);
  return entry;
}

function defaultRatingFor(isModernSystem) {
  return isModernSystem ? DEFAULT_RATING_MODERN : DEFAULT_RATING_LEGACY;
}

async function predictRatingDelta(handle, contestId, virtualRank, virtualStartTime, { contestEndTime = null } = {}) {
  const isModernSystem = virtualStartTime >= MODERN_RATING_SYSTEM_TIMESTAMP;
  const userRating = await getRatingAtTime(handle, virtualStartTime);
  const ratedCount = await getRatedContestCountAtTime(handle, virtualStartTime);

  // Convert displayed rating to internal rating for Elo calculation
  const internalUserRating = getInternalRating(userRating, ratedCount, isModernSystem);

  const { summary, pending } = await fetchRatingSummary(contestId, { contestEndTime });

  if (!summary || summary.count === 0) {
    return {
      delta: null,
      newRating: userRating,
      confidence: pending ? 'estimated' : 'unrated',
      ratingBefore: userRating,
      performanceRating: null,
      pending
    };
  }

  if (!summary.hasRealChanges) {
    return { delta: null, newRating: userRating, confidence: 'unrated', ratingBefore: userRating, performanceRating: null, pending: false };
  }

  const result = await runInWorker('ratingCompute', {
    summary,
    defaultRating: defaultRatingFor(isModernSystem),
    internalUserRating,
    rank: virtualRank,
    cacheKey: contestId
  });

  // Convert internal new rating back to displayed rating
  const newDisplayedRating = getDisplayRating(result.newRating, ratedCount + 1, isModernSystem);
  const delta = newDisplayedRating - userRating;
  return {
    delta,
    newRating: newDisplayedRating,
    performanceRating: result.performanceRating,
    confidence: 'high',
    ratingBefore: userRating,
    pending: false
  };
}

async function getPerformanceRating(contestId, rank, timestamp = Date.now() / 1000, { contestEndTime = null } = {}) {
  if (!rank || rank <= 0) return null;

  const { summary } = await fetchRatingSummary(contestId, { contestEndTime });
  if (!summary || summary.count === 0 || !summary.hasRealChanges) return null;

  const isModernSystem = timestamp >= MODERN_RATING_SYSTEM_TIMESTAMP;
  const result = await runInWorker('ratingCompute', {
    summary,
    defaultRating: defaultRatingFor(isModernSystem),
    internalUserRating: null,
    rank,
    cacheKey: contestId
  });
  return result.performanceRating;
}

/** Drops in-memory caches (after Clear Data / Force Refresh). */
function resetRatingMemory(handle) {
  if (handle) historyMemo.delete(storage.handleKey(handle));
  else {
    historyMemo.clear();
    summaryMemo.clear();
  }
}

export {
  MODERN_RATING_SYSTEM_TIMESTAMP,
  getRatingHistory,
  getRatingAtTime,
  getRatedContestCountAtTime,
  fetchRatingSummary,
  predictRatingDelta,
  getPerformanceRating,
  getPerformanceRating as getPurePerformanceRating,
  refreshRatingHistory,
  resetRatingMemory
};
