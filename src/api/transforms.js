/**
 * Pure reducers that shrink large Codeforces API payloads down to the data the
 * extension actually uses. They run inside the parse worker (see
 * src/workers/), so multi-megabyte JSON is parsed and discarded off the UI
 * thread and only a few KB are sent back. They also run in-thread as a
 * fallback when Workers are unavailable (e.g. unit tests).
 */
import { computeRatingSummary } from '../utils/ratingCalculator.js';

const PARTICIPATION_TYPES = new Set(['VIRTUAL', 'OUT_OF_COMPETITION']);

function slimSubmission(sub) {
  const author = sub.author || {};
  return {
    id: sub.id,
    contestId: sub.contestId,
    creationTimeSeconds: sub.creationTimeSeconds,
    verdict: sub.verdict,
    passedTestCount: sub.passedTestCount || 0,
    problem: {
      index: sub.problem ? sub.problem.index : undefined,
      name: sub.problem ? sub.problem.name : undefined
    },
    author: {
      participantType: author.participantType,
      startTimeSeconds: author.startTimeSeconds,
      teamId: author.teamId,
      teamName: author.teamName,
      members: (author.members || []).map(m => ({ handle: m.handle }))
    }
  };
}

function isFinalVerdict(verdict) {
  return verdict !== undefined && verdict !== null && verdict !== 'TESTING';
}

/**
 * user.status -> digest used for discovery and incremental sync.
 */
function statusDigest(result) {
  const list = Array.isArray(result) ? result : [];
  const participations = [];
  const solvedKeys = new Set();
  let minId = null;
  let maxId = null;
  let nonFinalMinId = null;
  let canonicalHandle = null;

  for (const sub of list) {
    const id = typeof sub.id === 'number' ? sub.id : null;
    if (id !== null) {
      if (minId === null || id < minId) minId = id;
      if (maxId === null || id > maxId) maxId = id;
      if (!isFinalVerdict(sub.verdict) && (nonFinalMinId === null || id < nonFinalMinId)) {
        nonFinalMinId = id;
      }
    }
    if (sub.verdict === 'OK' && sub.contestId && sub.problem && sub.problem.index) {
      solvedKeys.add(`${sub.contestId}_${sub.problem.index}`);
    }
    if (sub.author && PARTICIPATION_TYPES.has(sub.author.participantType)) {
      participations.push(slimSubmission(sub));
    }
    if (!canonicalHandle && sub.author && Array.isArray(sub.author.members) && sub.author.members.length === 1) {
      canonicalHandle = sub.author.members[0].handle || null;
    }
  }

  return {
    count: list.length,
    minId,
    maxId,
    nonFinalMinId,
    canonicalHandle,
    participations,
    solvedKeys: Array.from(solvedKeys)
  };
}

function slimContest(c) {
  return {
    id: c.id,
    name: c.name,
    type: c.type,
    phase: c.phase,
    durationSeconds: c.durationSeconds,
    startTimeSeconds: c.startTimeSeconds
  };
}

/**
 * contest.list -> only the fields used by the UI and eligibility logic.
 */
function contestListSlim(result) {
  return (Array.isArray(result) ? result : []).map(slimContest);
}

/**
 * problemset.problems -> { [contestId]: problemCount }
 */
function problemCounts(result) {
  const counts = {};
  const problems = result && Array.isArray(result.problems) ? result.problems : [];
  for (const p of problems) {
    if (p.contestId) counts[p.contestId] = (counts[p.contestId] || 0) + 1;
  }
  return counts;
}

/**
 * contest.standings (official rows) -> contest meta, problem list and the
 * (points, penalty) of every official contestant, sorted best-first.
 */
function standingsSummary(result) {
  const contest = result && result.contest ? slimContest(result.contest) : null;
  const problems = (result && Array.isArray(result.problems) ? result.problems : []).map(p => ({
    index: p.index,
    name: p.name,
    points: p.points
  }));
  const rows = result && Array.isArray(result.rows) ? result.rows : [];
  const scores = [];
  for (const r of rows) {
    const type = r.party && r.party.participantType;
    if (type && type !== 'CONTESTANT') continue;
    scores.push([r.points || 0, r.penalty || 0]);
  }
  scores.sort((a, b) => (b[0] - a[0]) || (a[1] - b[1]));
  return {
    contest,
    problems,
    points: scores.map(s => s[0]),
    penalties: scores.map(s => s[1])
  };
}

/**
 * contest.ratingChanges -> compact rating summary (histogram + adjustments).
 */
function ratingSummary(result) {
  return computeRatingSummary(Array.isArray(result) ? result : []);
}

const TRANSFORMS = {
  statusDigest,
  contestListSlim,
  problemCounts,
  standingsSummary,
  ratingSummary
};

function applyTransform(name, result) {
  if (!name) return result;
  const fn = TRANSFORMS[name];
  if (!fn) throw new Error(`Unknown transform: ${name}`);
  return fn(result);
}

export {
  TRANSFORMS,
  applyTransform,
  statusDigest,
  contestListSlim,
  problemCounts,
  standingsSummary,
  ratingSummary,
  slimSubmission
};
