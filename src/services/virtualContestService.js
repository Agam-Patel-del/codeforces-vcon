import * as api from '../api/codeforcesApi.js';
import { CodeforcesApiError } from '../api/codeforcesApi.js';
import * as storage from './storageService.js';
import * as ratingService from './ratingService.js';
import {
  getVirtualContestKey,
  getContestUrl,
  getVirtualStandingsUrl,
  getContestType,
  isCombinedDiv1Div2Contest,
  isPlaceholderContestName
} from '../utils/contest.js';
import { deriveRatedRange, isRatingInRange } from '../utils/eligibility.js';

// Codeforces Round #480 timestamp (May 8, 2018): Blog 59228 rating thresholds update
const CF_ROUND_480_TIMESTAMP = 1525791900;

const GYM_ID_THRESHOLD = 100000;
const CONTEST_LIST_MAX_AGE_MS = 6 * 3600 * 1000;
const MISSING_ID_REFETCH_MIN_MS = 10 * 60 * 1000;
const PROBLEM_COUNTS_MAX_AGE_MS = 3 * 24 * 3600 * 1000;
const GYM_LIST_REFETCH_MIN_MS = 24 * 3600 * 1000;

// user.status incremental paging
const STATUS_FIRST_PAGE = 100;
const STATUS_NEXT_PAGE = 2000;
const STATUS_MAX_PAGES = 100;

function isGymId(contestId) {
  return contestId >= GYM_ID_THRESHOLD;
}

function hasParallelDivContest(contestMap, contestId, contestStartTime, targetDiv) {
  if (!contestMap || !contestStartTime) return false;
  for (const other of contestMap.values()) {
    if (other.startTimeSeconds === contestStartTime && other.id !== contestId) {
      const otherName = (other.name || '').toLowerCase();
      const hasDiv1 = otherName.includes('div. 1') || otherName.includes('div 1');
      const hasDiv2 = otherName.includes('div. 2') || otherName.includes('div 2');
      if (targetDiv === 'div1' && hasDiv1 && !hasDiv2) return true;
      if (targetDiv === 'div2' && hasDiv2 && !hasDiv1) return true;
    }
  }
  return false;
}

/**
 * Fallback eligibility from the contest name and historical Codeforces
 * division rules. Used only when the contest's own rating results are not
 * available or too small to tell the rated range (see utils/eligibility.js).
 */
function isIneligibleByName({ contestType, contestName, rating, contestMap, contestId, contestStartTime, contestTime }) {
  if (isCombinedDiv1Div2Contest(contestName)) return false;
  // "(Unrated, Div. 1, ...)": nobody is rated, so nobody is ineligible.
  if (/\bunrated\b/i.test(contestName || '')) return false;
  if (contestType === 'div4') return rating >= 1400;
  if (contestType === 'div3') return rating >= 1600;
  if (contestType === 'educational') return rating >= 2100;
  if (contestType === 'div2') {
    const isParallelDiv1 = hasParallelDivContest(contestMap, contestId, contestStartTime, 'div1');
    // Under Blog 59228 rules (since Round 480, May 2018):
    // - Standalone Div. 2: rated for Candidate Masters (< 2100)
    // - Parallel Div. 2: Candidate Masters must register for Div. 1; Div. 2 is rated only for < 1900
    const div2Threshold = !isParallelDiv1 && contestTime >= CF_ROUND_480_TIMESTAMP ? 2100 : 1900;
    return rating >= div2Threshold;
  }
  // Div. 1 contests (standalone or parallel) are rated strictly for rating >= 1900
  if (contestType === 'div1') return rating < 1900;
  return false;
}

// ---------------------------------------------------------------------------
// Contest metadata (contest.list, gym metadata, problem counts)
// ---------------------------------------------------------------------------
let contestListMemo = null; // { list, fetchedAt }
let lastMissingRefetch = 0;
let lastGymListFetch = 0;

async function loadContestList() {
  if (contestListMemo) return contestListMemo;
  const list = await storage.getCachedContestList();
  const fetchedAt = await storage.getContestListFetchedAt();
  contestListMemo = { list: Array.isArray(list) ? list : null, fetchedAt };
  return contestListMemo;
}

/**
 * Returns a Map(contestId -> contest) for regular contests. Refreshes the
 * cached contest.list when it is older than CONTEST_LIST_MAX_AGE_MS or when a
 * required (non-gym) contest id is missing from it.
 */
async function getContestMap({ requiredIds = [], allowNetwork = true } = {}) {
  const { list, fetchedAt } = await loadContestList();
  let map = new Map((list || []).map(c => [c.id, c]));

  if (allowNetwork) {
    const now = Date.now();
    const stale = !list || now - fetchedAt > CONTEST_LIST_MAX_AGE_MS;
    const missing = requiredIds.some(id => !isGymId(id) && !map.has(id));
    const mayRefetchForMissing = missing && now - Math.max(fetchedAt, lastMissingRefetch) > MISSING_ID_REFETCH_MIN_MS;
    if (stale || mayRefetchForMissing) {
      if (missing) lastMissingRefetch = now;
      try {
        const fresh = await api.getContestListSlim();
        if (Array.isArray(fresh) && fresh.length > 0) {
          await storage.setCachedContestList(fresh);
          contestListMemo = { list: fresh, fetchedAt: Date.now() };
          map = new Map(fresh.map(c => [c.id, c]));
        }
      } catch (e) {
        // Keep using the cached list.
      }
    }
  }
  return map;
}

/**
 * Makes sure gym metadata (name/duration) exists for the given gym ids by
 * fetching the gym contest list at most once per GYM_LIST_REFETCH_MIN_MS.
 */
async function ensureGymMetadata(gymIds, { allowNetwork = true } = {}) {
  let gymMetadata = await storage.getCachedGymMetadata();
  const missing = gymIds.filter(id => !gymMetadata[id]);
  if (!allowNetwork || missing.length === 0 || Date.now() - lastGymListFetch < GYM_LIST_REFETCH_MIN_MS) {
    return gymMetadata;
  }
  lastGymListFetch = Date.now();
  try {
    const gyms = await api.getContestListSlim(true);
    const byId = new Map((gyms || []).map(c => [c.id, c]));
    for (const id of missing) {
      const g = byId.get(id);
      if (g) await storage.setCachedGymMetadataItem(id, g);
    }
    gymMetadata = await storage.getCachedGymMetadata();
  } catch (e) {
    // Names stay as placeholders; not critical.
  }
  return gymMetadata;
}

async function getContestProblemCountsMap({ requiredIds = [], allowNetwork = true } = {}) {
  let counts = await storage.getCachedContestProblemCounts();
  const fetchedAt = await storage.getProblemCountsFetchedAt();
  const missing = requiredIds.some(id => !isGymId(id) && !(counts && counts[id]));
  const stale = !counts || (missing && Date.now() - fetchedAt > PROBLEM_COUNTS_MAX_AGE_MS);
  if (allowNetwork && stale) {
    try {
      const fresh = await api.getProblemCounts();
      if (fresh && typeof fresh === 'object') {
        counts = fresh;
        await storage.setCachedContestProblemCounts(counts);
      }
    } catch (e) {
      console.warn('Failed to fetch problemset problem counts:', e);
    }
  }
  return counts || {};
}

// ---------------------------------------------------------------------------
// Submissions sync (incremental user.status)
// ---------------------------------------------------------------------------
function submissionKey(sub) {
  if (typeof sub.id === 'number') return `id:${sub.id}`;
  return `${sub.contestId}_${sub.creationTimeSeconds}_${sub.problem && sub.problem.index}`;
}

const solvedMemo = new Map(); // handleKey -> Set

async function getSolvedSet(handle) {
  const hk = storage.handleKey(handle);
  if (!solvedMemo.has(hk)) {
    solvedMemo.set(hk, new Set(await storage.getCachedAllSolved(handle)));
  }
  return solvedMemo.get(hk);
}

/**
 * Brings the cached participation submissions up to date.
 *
 * The first sync downloads the full history once. Later syncs only page
 * through submissions newer than the stored watermark (usually a single
 * small request), which keeps the extension fast for users with tens of
 * thousands of submissions.
 *
 * Watermark = highest submission id below which every submission had a final
 * verdict at sync time, so verdicts still "in queue/testing" get re-read.
 */
async function syncUserSubmissions(handle, { full = false } = {}) {
  const cached = full ? null : await storage.getCachedUserSubmissions(handle);

  if (!cached || typeof cached.watermark !== 'number' || !Array.isArray(cached.participations)) {
    const digest = await api.getUserStatusDigest(handle);
    const state = {
      watermark: digest.nonFinalMinId != null ? digest.nonFinalMinId - 1 : (digest.maxId || 0),
      participations: digest.participations,
      canonicalHandle: digest.canonicalHandle || null,
      fetchedAt: Date.now()
    };
    await storage.setCachedUserSubmissions(handle, state);
    await storage.setCachedAllSolved(handle, digest.solvedKeys);
    solvedMemo.set(storage.handleKey(handle), new Set(digest.solvedKeys));
    return state;
  }

  const fresh = new Map();
  const solved = await getSolvedSet(handle);
  let nonFinalMin = null;
  let maxId = null;
  let canonicalHandle = cached.canonicalHandle || null;
  let from = 1;
  let count = STATUS_FIRST_PAGE;

  for (let page = 0; page < STATUS_MAX_PAGES; page++) {
    const digest = await api.getUserStatusDigest(handle, from, count);
    for (const sub of digest.participations) fresh.set(submissionKey(sub), sub);
    for (const key of digest.solvedKeys) solved.add(key);
    if (digest.nonFinalMinId != null && (nonFinalMin === null || digest.nonFinalMinId < nonFinalMin)) {
      nonFinalMin = digest.nonFinalMinId;
    }
    if (digest.maxId != null && (maxId === null || digest.maxId > maxId)) maxId = digest.maxId;
    if (!canonicalHandle && digest.canonicalHandle) canonicalHandle = digest.canonicalHandle;

    if (digest.count < count) break; // reached the oldest submission
    if (digest.minId != null && digest.minId <= cached.watermark) break; // caught up
    from += count;
    count = STATUS_NEXT_PAGE;
  }

  // Newest first, then everything we already had (fresh copies win).
  const merged = new Map(fresh);
  for (const sub of cached.participations) {
    const key = submissionKey(sub);
    if (!merged.has(key)) merged.set(key, sub);
  }

  const state = {
    watermark: nonFinalMin !== null
      ? nonFinalMin - 1
      : Math.max(cached.watermark, maxId !== null ? maxId : cached.watermark),
    participations: Array.from(merged.values()),
    canonicalHandle,
    fetchedAt: Date.now()
  };
  await storage.setCachedUserSubmissions(handle, state);
  await storage.setCachedAllSolved(handle, Array.from(solved));
  return state;
}

function groupParticipations(participations) {
  const groups = new Map();
  for (const sub of participations) {
    const vStartTime = sub.author.startTimeSeconds || sub.creationTimeSeconds;
    const key = getVirtualContestKey(sub.contestId, vStartTime);
    if (!groups.has(key)) {
      const isTeam = Boolean(
        sub.author.teamId ||
        sub.author.teamName ||
        (sub.author.members && sub.author.members.length > 1)
      );
      groups.set(key, {
        contestId: sub.contestId,
        virtualStartTime: vStartTime,
        participationType: sub.author.participantType === 'OUT_OF_COMPETITION' ? 'unrated' : 'virtual',
        isTeam,
        teamName: sub.author.teamName || null,
        teamMembers: (sub.author.members || []).map(m => m.handle),
        submissions: []
      });
    }
    groups.get(key).submissions.push(sub);
  }
  return Array.from(groups.values());
}

async function discoverVirtualContestsDetailed(handle, { full = false } = {}) {
  const state = await syncUserSubmissions(handle, { full });
  return {
    groups: groupParticipations(state.participations),
    canonicalHandle: state.canonicalHandle || null
  };
}

async function discoverVirtualContests(handle, options = {}) {
  return (await discoverVirtualContestsDetailed(handle, options)).groups;
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------
function resolveContestInfo(contestId, contestMap, gymMetadata = {}) {
  if (isGymId(contestId)) return gymMetadata[contestId] || null;
  return (contestMap && contestMap.get(contestId)) || null;
}

function createQuickVirtualContest(v, contestMap, problemCounts, gymMetadata = {}) {
  const isGym = isGymId(v.contestId);
  const isTeam = v.isTeam || false;
  const contestInfo = resolveContestInfo(v.contestId, contestMap, gymMetadata);
  const okIndices = new Set(
    (v.submissions || []).filter(s => s.verdict === 'OK').map(s => s.problem.index)
  );

  const contestName = contestInfo ? contestInfo.name : (isGym ? `Gym Contest ${v.contestId}` : `Contest ${v.contestId}`);
  const contestStartTime = contestInfo ? contestInfo.startTimeSeconds : null;
  const contestDurationSeconds = contestInfo ? contestInfo.durationSeconds : 0;

  return {
    contestId: v.contestId,
    contestName,
    contestStartTime,
    contestDurationSeconds,
    virtualStartTime: v.virtualStartTime,
    rank: null,
    solvedCount: okIndices.size,
    totalProblems: (problemCounts && problemCounts[v.contestId]) || '-',
    upsolvedCount: 0,
    solvedProblems: [],
    unsolvedProblems: [],
    ratingBefore: null,
    predictedRatingDelta: null,
    predictedRatingAfter: null,
    performanceRating: null,
    ratingConfidence: (isGym || isTeam) ? 'unrated' : 'estimating',
    contestType: getContestType(contestName, v.contestId),
    participationType: v.participationType || (isGym ? 'unrated' : 'virtual'),
    isOfficial: false,
    isUnrated: isGym || isTeam,
    isIneligible: false,
    isTeam,
    teamName: v.teamName || null,
    teamMembers: v.teamMembers || [],
    contestUrl: getContestUrl(v.contestId),
    virtualStandingsUrl: getVirtualStandingsUrl(v.contestId),
    submissions: v.submissions || [],
    key: getVirtualContestKey(v.contestId, v.virtualStartTime),
    isEnriched: false
  };
}

/** True when a row still needs (re-)enrichment. */
function isPendingEnrichment(row) {
  return Boolean(row) && (row.isEnriched === false || row.needsRefresh === true);
}

/**
 * Decides whether a cached enriched row should be recomputed, e.g. because
 * it was computed with missing metadata, before ratings were published, or
 * after a failed request.
 */
function cachedRowNeedsRefresh(row, contestInfo) {
  if (!row || row.isEnriched === false) return true;
  if (row.enrichError || row.ratingPending) return true;
  if (!isGymId(row.contestId) && row.rank == null && !row.rankUnavailable) return true;
  if (isPlaceholderContestName(row.contestName) && contestInfo && contestInfo.name) return true;
  // Rows cached before eligibility was derived from contest results.
  if (!isGymId(row.contestId) && !row.isTeam && row.rank > 0 && row.eligibilitySource === undefined) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Standings (official rows reduced to points/penalty) + rank simulation
// ---------------------------------------------------------------------------
const STANDINGS_MEMO_LIMIT = 6;
const standingsMemo = new Map();

async function getStandingsSummary(contestId) {
  if (standingsMemo.has(contestId)) return standingsMemo.get(contestId);
  const summary = await api.getContestStandingsSummary(contestId);
  standingsMemo.set(contestId, summary);
  if (standingsMemo.size > STANDINGS_MEMO_LIMIT) {
    standingsMemo.delete(standingsMemo.keys().next().value);
  }
  return summary;
}

function countWrongTries(submissions, index, beforeTime) {
  return submissions.filter(s =>
    s.problem.index === index &&
    (beforeTime === undefined || s.creationTimeSeconds < beforeTime) &&
    s.verdict !== 'OK' &&
    s.verdict !== 'COMPILATION_ERROR' &&
    s.passedTestCount > 0
  ).length;
}

function firstAccepted(submissions, index) {
  let best = null;
  for (const s of submissions) {
    if (s.verdict === 'OK' && s.problem.index === index && (!best || s.creationTimeSeconds < best.creationTimeSeconds)) {
      best = s;
    }
  }
  return best;
}

/**
 * Simulates the rank the virtual participant would have had among the
 * official contestants (CF or ICPC scoring).
 */
function simulateVirtualRank(summary, submissions, virtualStartTime, contestInfo) {
  if (!summary || !Array.isArray(summary.points) || summary.points.length === 0) return null;
  const problems = summary.problems || [];
  const contestType = summary.contest && summary.contest.type;
  const contestDurationSeconds = (summary.contest && summary.contest.durationSeconds) ||
    (contestInfo && contestInfo.durationSeconds) || 7200;
  const durationMinutes = Math.max(1, Math.round(contestDurationSeconds / 60));
  const timeCoefficient = (durationMinutes * 25) / 12;

  let myPoints = 0;
  let myPenalty = 0;
  for (const p of problems) {
    const okSub = firstAccepted(submissions, p.index);
    if (!okSub) continue;
    const solveTimeMinutes = Math.max(0, Math.floor((okSub.creationTimeSeconds - virtualStartTime) / 60));
    const wrongTries = countWrongTries(submissions, p.index, okSub.creationTimeSeconds);
    if (contestType === 'ICPC' || p.points === undefined) {
      myPoints += 1;
      myPenalty += solveTimeMinutes + 10 * wrongTries;
    } else {
      const maxPoints = p.points;
      const timeLoss = Math.floor((maxPoints * solveTimeMinutes) / timeCoefficient);
      let pts = maxPoints - timeLoss - 50 * wrongTries;
      pts = Math.max(pts, Math.round(maxPoints * 0.3));
      myPoints += pts;
    }
  }

  const isIcpc = contestType === 'ICPC' || (problems[0] && problems[0].points === undefined);
  const { points, penalties } = summary;
  let better = 0;
  for (let i = 0; i < points.length; i++) {
    if (points[i] > myPoints || (isIcpc && points[i] === myPoints && penalties[i] < myPenalty)) {
      better++;
    } else if (points[i] < myPoints) {
      break; // rows are sorted by points descending
    }
  }
  return better + 1;
}

async function enrichVirtualContest(contestId, virtualStartTime, submissions, handle, contestMap, participationType = 'virtual', { isTeam = false, teamName = null, teamMembers = [] } = {}) {
  if (!contestMap || contestMap.size === 0) {
    contestMap = await getContestMap({ allowNetwork: false });
  }
  const isGym = isGymId(contestId);
  const gymMetadata = isGym ? await storage.getCachedGymMetadata() : {};
  const contestInfo = resolveContestInfo(contestId, contestMap, gymMetadata);
  submissions = submissions || [];

  let standings = null;
  let enrichError = false;
  let rankUnavailable = false;
  if (!isGym) {
    try {
      standings = await getStandingsSummary(contestId);
    } catch (e) {
      // An explicit Codeforces error (e.g. standings hidden for this contest)
      // won't change on retry; network/limit failures will be retried later.
      if (e instanceof CodeforcesApiError) rankUnavailable = true;
      else enrichError = true;
    }
  }

  const virtualRank = isGym ? null : simulateVirtualRank(standings, submissions, virtualStartTime, contestInfo);
  if (!isGym && standings && (!Array.isArray(standings.points) || standings.points.length === 0)) {
    rankUnavailable = true; // no official contestants to compare against
  }

  const solvedIndices = new Set(
    submissions.filter(s => s.verdict === 'OK').map(s => s.problem.index)
  );

  let problemsList = standings && Array.isArray(standings.problems) ? standings.problems.slice() : [];
  if (problemsList.length === 0) {
    const seen = new Set();
    for (const s of submissions) {
      if (!seen.has(s.problem.index)) {
        seen.add(s.problem.index);
        problemsList.push({ index: s.problem.index, name: s.problem.name });
      }
    }
    problemsList.sort((a, b) => a.index.localeCompare(b.index));
  }

  const allSolvedSet = await getSolvedSet(handle);

  const solvedProblems = [];
  const unsolvedProblems = [];
  for (const p of problemsList) {
    if (solvedIndices.has(p.index)) {
      const okSub = firstAccepted(submissions, p.index);
      solvedProblems.push({
        index: p.index,
        name: p.name,
        solvedTimeSeconds: okSub ? okSub.creationTimeSeconds : 0,
        wrongAttempts: countWrongTries(submissions, p.index, okSub ? okSub.creationTimeSeconds : undefined)
      });
    } else {
      unsolvedProblems.push({
        index: p.index,
        name: p.name,
        wrongAttempts: countWrongTries(submissions, p.index),
        upsolved: allSolvedSet.has(`${contestId}_${p.index}`)
      });
    }
  }
  const upsolvedCount = unsolvedProblems.filter(p => p.upsolved).length;

  const cfContest = standings && standings.contest;
  const contestName = (contestInfo && contestInfo.name) || (cfContest && cfContest.name) || (isGym ? `Gym Contest ${contestId}` : `Contest ${contestId}`);
  const contestStartTime = (contestInfo && contestInfo.startTimeSeconds) || (cfContest && cfContest.startTimeSeconds) || null;
  const contestDurationSeconds = (contestInfo && contestInfo.durationSeconds) || (cfContest && cfContest.durationSeconds) || 0;
  const contestPhase = (cfContest && cfContest.phase) || (contestInfo && contestInfo.phase) || null;
  const contestEndTime = contestStartTime && contestDurationSeconds ? contestStartTime + contestDurationSeconds : null;
  const resolvedContestType = getContestType(contestName, contestId);

  let ratingBefore = null;
  let predictedRatingDelta = null;
  let predictedRatingAfter = null;
  let performanceRating = null;
  let ratingConfidence = (isGym || isTeam) ? 'unrated' : 'estimated';
  let isUnratedByDivision = false;
  let ratingPending = false;
  let ratedRange = null;
  let eligibilitySource = null;
  let isContestUnrated = false;

  if (!isGym && !isTeam) {
    ratingBefore = await ratingService.getRatingAtTime(handle, virtualStartTime);
    const contestTime = contestStartTime || virtualStartTime;

    // Prefer the range the contest was actually rated for, read from its
    // rating changes (memoized/cached, so prediction below reuses it).
    if (virtualRank > 0) {
      const { summary, pending } = await ratingService.fetchRatingSummary(contestId, { contestEndTime });
      if (summary && summary.hasRealChanges) ratedRange = deriveRatedRange(summary);
      // Final results where nobody's rating changed: unrated for everyone.
      else if (summary && !pending) isContestUnrated = true;
    }

    if (isContestUnrated) {
      eligibilitySource = 'results';
    } else if (ratedRange) {
      eligibilitySource = 'results';
      isUnratedByDivision = !isRatingInRange(ratingBefore, ratedRange);
    } else {
      eligibilitySource = 'name';
      isUnratedByDivision = isIneligibleByName({
        contestType: resolvedContestType,
        contestName,
        rating: ratingBefore,
        contestMap,
        contestId,
        contestStartTime,
        contestTime
      });
    }

    predictedRatingAfter = ratingBefore;

    if (virtualRank > 0 && !isUnratedByDivision) {
      const prediction = await ratingService.predictRatingDelta(handle, contestId, virtualRank, virtualStartTime, { contestEndTime });
      predictedRatingDelta = prediction.delta;
      predictedRatingAfter = prediction.newRating;
      performanceRating = prediction.performanceRating;
      ratingConfidence = prediction.confidence;
      ratingPending = Boolean(prediction.pending);
    } else if (isUnratedByDivision) {
      ratingConfidence = 'unrated';
      if (virtualRank > 0) {
        performanceRating = await ratingService.getPerformanceRating(contestId, virtualRank, virtualStartTime, { contestEndTime });
        if (performanceRating == null) {
          const { pending } = await ratingService.fetchRatingSummary(contestId, { contestEndTime });
          ratingPending = Boolean(pending);
        }
      }
    }

    if (predictedRatingDelta === 0 && performanceRating == null) {
      performanceRating = ratingBefore;
    }
  }

  // Standings/ratings are provisional until system testing has finished.
  if (!isGym && contestPhase && contestPhase !== 'FINISHED') {
    ratingPending = true;
  }

  return {
    contestId,
    contestName,
    contestStartTime,
    contestDurationSeconds,
    virtualStartTime,
    rank: virtualRank,
    solvedCount: solvedProblems.length,
    totalProblems: problemsList.length,
    upsolvedCount,
    solvedProblems,
    unsolvedProblems,
    ratingBefore,
    predictedRatingDelta,
    predictedRatingAfter,
    performanceRating,
    ratingConfidence,
    contestType: resolvedContestType,
    participationType,
    isOfficial: false,
    isUnrated: isGym || isUnratedByDivision || isTeam || isContestUnrated,
    isContestUnrated,
    isIneligible: isUnratedByDivision,
    ratedRange,
    eligibilitySource,
    isTeam,
    teamName,
    teamMembers,
    contestUrl: getContestUrl(contestId),
    virtualStandingsUrl: getVirtualStandingsUrl(contestId),
    submissions,
    fetchedAt: Math.floor(Date.now() / 1000),
    key: getVirtualContestKey(contestId, virtualStartTime),
    isEnriched: true,
    needsRefresh: false,
    enrichError,
    rankUnavailable,
    ratingPending
  };
}

// ---------------------------------------------------------------------------
// Load / discover
// ---------------------------------------------------------------------------
async function loadFromCache(handle) {
  const cachedData = await storage.getCachedVirtualContests(handle) || [];
  if (!cachedData || cachedData.length === 0) return null;

  const contestMap = await getContestMap({ allowNetwork: false });
  return {
    contests: cachedData,
    contestMap,
    lastSync: await storage.getLastSyncTime() || Date.now()
  };
}

async function loadOrDiscoverContests(handle, { full = false } = {}) {
  await storage.touchHandle(handle);
  const cachedData = await storage.getCachedVirtualContests(handle) || [];
  const cachedMap = new Map(cachedData.map(c => [c.key, c]));

  const [{ groups: discovered, canonicalHandle }] = await Promise.all([
    discoverVirtualContestsDetailed(handle, { full }),
    ratingService.refreshRatingHistory(handle)
  ]);

  const ids = Array.from(new Set(discovered.map(v => v.contestId)));
  const contestMap = await getContestMap({ requiredIds: ids });
  const gymMetadata = await ensureGymMetadata(ids.filter(isGymId));

  const needCounts = discovered
    .filter(v => !cachedMap.has(getVirtualContestKey(v.contestId, v.virtualStartTime)))
    .map(v => v.contestId);
  const problemCounts = await getContestProblemCountsMap({ requiredIds: needCounts });

  const merged = [];
  let unenrichedCount = 0;
  const nowSeconds = Math.floor(Date.now() / 1000);

  for (const v of discovered) {
    const contestInfo = resolveContestInfo(v.contestId, contestMap, gymMetadata);
    const durationSeconds = contestInfo ? contestInfo.durationSeconds : 0;

    if (durationSeconds > 0 && nowSeconds < v.virtualStartTime + durationSeconds) {
      continue; // Skip unfinished virtual contests
    }

    const key = getVirtualContestKey(v.contestId, v.virtualStartTime);
    const existing = cachedMap.get(key);

    if (existing && existing.isEnriched !== false) {
      const needsRefresh = cachedRowNeedsRefresh(existing, contestInfo);
      if (needsRefresh) unenrichedCount++;
      // Keep showing the cached values while the row is recomputed; always
      // use the freshest submissions for that recomputation.
      merged.push({ ...existing, submissions: v.submissions, needsRefresh });
    } else {
      unenrichedCount++;
      merged.push(createQuickVirtualContest(v, contestMap, problemCounts, gymMetadata));
    }
  }

  return {
    contests: merged,
    contestMap,
    problemCounts,
    unenrichedCount,
    canonicalHandle,
    lastSync: await storage.getLastSyncTime() || Date.now()
  };
}

// ---------------------------------------------------------------------------
// Enrichment + batched persistence
// ---------------------------------------------------------------------------
const pendingStorageUpdates = new Map(); // handleKey -> { handle, rows: Map(key -> row) }
// Bumped by resetServiceMemory(); results of enrichments that started before a
// reset (Force Refresh / Clear Data) are never written to storage.
let serviceEpoch = 0;
let storageFlushTimeout = null;
let flushChain = Promise.resolve();

function flushStorageUpdates() {
  if (storageFlushTimeout) {
    clearTimeout(storageFlushTimeout);
    storageFlushTimeout = null;
  }
  const batches = Array.from(pendingStorageUpdates.values());
  pendingStorageUpdates.clear();
  flushChain = flushChain.then(async () => {
    for (const { handle, rows } of batches) {
      if (rows.size === 0) continue;
      try {
        await storage.mergeCachedVirtualContests(handle, Array.from(rows.values()));
        await storage.setLastSyncTime();
      } catch (e) {
        console.warn(`Failed to flush virtual contests to storage for handle ${handle}:`, e);
      }
    }
  });
  return flushChain;
}

/** Drops queued (not yet written) rows, e.g. after Force Refresh / Clear Data. */
function discardPendingUpdates(handle) {
  if (handle) pendingStorageUpdates.delete(storage.handleKey(handle));
  else pendingStorageUpdates.clear();
}

async function enrichSingleContest(handle, contestObj, contestMap) {
  if (!isPendingEnrichment(contestObj)) {
    return contestObj;
  }

  const epoch = serviceEpoch;
  const enriched = await enrichVirtualContest(
    contestObj.contestId,
    contestObj.virtualStartTime,
    contestObj.submissions || [],
    handle,
    contestMap,
    contestObj.participationType,
    { isTeam: contestObj.isTeam || false, teamName: contestObj.teamName || null, teamMembers: contestObj.teamMembers || [] }
  );

  if (epoch !== serviceEpoch) return enriched;

  const hk = storage.handleKey(handle);
  if (!pendingStorageUpdates.has(hk)) {
    pendingStorageUpdates.set(hk, { handle, rows: new Map() });
  }
  pendingStorageUpdates.get(hk).rows.set(enriched.key, enriched);

  if (!storageFlushTimeout) {
    storageFlushTimeout = setTimeout(() => {
      storageFlushTimeout = null;
      flushStorageUpdates();
    }, 2000);
  }

  return enriched;
}

function resetServiceMemory(handle) {
  serviceEpoch++;
  discardPendingUpdates(handle);
  if (handle) solvedMemo.delete(storage.handleKey(handle));
  else {
    solvedMemo.clear();
    standingsMemo.clear();
    contestListMemo = null;
  }
  ratingService.resetRatingMemory(handle);
}

export {
  discoverVirtualContests,
  discoverVirtualContestsDetailed,
  syncUserSubmissions,
  simulateVirtualRank,
  enrichVirtualContest,
  enrichSingleContest,
  isIneligibleByName,
  isPendingEnrichment,
  cachedRowNeedsRefresh,
  loadFromCache,
  loadOrDiscoverContests,
  getContestMap,
  getContestProblemCountsMap,
  flushStorageUpdates,
  discardPendingUpdates,
  resetServiceMemory
};
