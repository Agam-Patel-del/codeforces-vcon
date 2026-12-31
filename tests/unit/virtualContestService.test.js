import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import {
  installLocalStorage,
  freshImport,
  createApiFetch,
  jsonResponse
} from '../helpers/env.js';
import { configureApi } from '../../src/api/codeforcesApi.js';

configureApi({ minIntervalMs: 0, retryBaseDelayMs: 1 });

async function loadService() {
  installLocalStorage();
  const service = await freshImport('src/services/virtualContestService.js', `-vcs-${Math.random()}`);
  const storage = await freshImport('src/services/storageService.js', `-vcs-storage-${Math.random()}`);
  await storage.storageReady();
  // Service-level singletons (rating history, solved sets) must not leak between tests.
  service.resetServiceMemory(null);
  return { service, storage };
}

function statusSubmission(participantType, contestId, index, verdict, creationTimeSeconds, startTimeSeconds, id) {
  return {
    id,
    author: { participantType, startTimeSeconds, members: [{ handle: 'Tester' }] },
    contestId,
    problem: { index, name: `Problem ${index}` },
    verdict,
    creationTimeSeconds,
    passedTestCount: verdict === 'OK' ? 0 : 1
  };
}

const FAR_PAST = 1500000000;

test('discoverVirtualContests groups VIRTUAL/OUT_OF_COMPETITION submissions by contest and start time', async () => {
  const { service } = await loadService();
  const status = [
    statusSubmission('VIRTUAL', 100, 'A', 'OK', 1200, 1000, 4),
    statusSubmission('VIRTUAL', 100, 'B', 'WRONG_ANSWER', 1300, 1000, 3),
    statusSubmission('OUT_OF_COMPETITION', 200, 'C', 'OK', 2500, 2000, 2),
    statusSubmission('CONTESTANT', 300, 'A', 'OK', 3500, 3000, 1)
  ];
  globalThis.fetch = createApiFetch([{ endpoint: 'user.status', result: status }]);

  const groups = await service.discoverVirtualContests('tester');
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => `${g.contestId}_${g.virtualStartTime}`), ['100_1000', '200_2000']);
  assert.equal(groups[0].submissions.length, 2);
  assert.equal(groups[0].participationType, 'virtual');
  assert.equal(groups[1].participationType, 'unrated');
});

test('submission sync is incremental after the first full download', async () => {
  const { service, storage } = await loadService();
  let history = [
    statusSubmission('VIRTUAL', 100, 'A', 'OK', 1200, 1000, 10),
    statusSubmission('PRACTICE', 50, 'A', 'OK', 900, undefined, 9)
  ];
  const requests = [];
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    requests.push({ from: u.searchParams.get('from'), count: u.searchParams.get('count') });
    const from = Number(u.searchParams.get('from') || 1);
    const count = Number(u.searchParams.get('count') || history.length);
    return jsonResponse(history.slice(from - 1, from - 1 + count));
  };

  await service.syncUserSubmissions('tester');
  assert.deepEqual(requests, [{ from: null, count: null }]); // first sync: full history
  assert.equal((await storage.getCachedUserSubmissions('tester')).watermark, 10);

  // A new virtual (with one submission still being judged) arrives.
  history = [
    statusSubmission('VIRTUAL', 200, 'B', 'TESTING', 5100, 5000, 12),
    statusSubmission('VIRTUAL', 200, 'A', 'OK', 5050, 5000, 11),
    ...history
  ];
  requests.length = 0;
  const state = await service.syncUserSubmissions('tester');
  assert.deepEqual(requests, [{ from: '1', count: '100' }]); // one small page
  assert.equal(state.participations.length, 3);
  assert.equal(state.watermark, 11); // below the non-final submission 12
  assert.deepEqual((await storage.getCachedAllSolved('tester')).sort(), ['100_A', '200_A', '50_A']);

  // Verdict of 12 becomes final: it must be re-read and replace the old copy.
  history[0] = statusSubmission('VIRTUAL', 200, 'B', 'OK', 5100, 5000, 12);
  const state2 = await service.syncUserSubmissions('tester');
  const sub12 = state2.participations.filter((s) => s.id === 12);
  assert.equal(sub12.length, 1);
  assert.equal(sub12[0].verdict, 'OK');
  assert.equal(state2.watermark, 12);
});

test('loadOrDiscoverContests creates quick contests, skips unfinished, and keeps enriched cache', async () => {
  const { service, storage } = await loadService();

  const enriched = {
    key: '100_1000', contestId: 100, contestName: 'Codeforces Round #100 (Div. 2)', virtualStartTime: 1000,
    rank: 4, isEnriched: true, eligibilitySource: 'results', contestDurationSeconds: 7200
  };
  await storage.setCachedVirtualContests('tester', [enriched]);
  await storage.setCachedContestList([
    { id: 100, name: 'Codeforces Round #100 (Div. 2)', startTimeSeconds: 100, durationSeconds: 7200 },
    { id: 200, name: 'Codeforces Round #200 (Div. 2)', startTimeSeconds: 200, durationSeconds: 7200 },
    { id: 300, name: 'Codeforces Round #300 (Div. 2)', startTimeSeconds: 300, durationSeconds: 7200 }
  ]);
  await storage.setCachedContestProblemCounts({ 100: 2, 200: 1, 300: 5 });

  const now = Math.floor(Date.now() / 1000);
  const status = [
    statusSubmission('VIRTUAL', 100, 'A', 'OK', 1200, 1000, 3),
    statusSubmission('VIRTUAL', 200, 'A', 'OK', now - 10, now - 20, 2),
    statusSubmission('VIRTUAL', 300, 'A', 'OK', 4000, 3000, 1)
  ];
  globalThis.fetch = createApiFetch([
    { endpoint: 'user.status', result: status },
    { endpoint: 'user.rating', result: [] }
  ]);

  const result = await service.loadOrDiscoverContests('tester');
  assert.equal(result.contests.length, 2); // unfinished contest 200 skipped
  const cached = result.contests.find((c) => c.key === '100_1000');
  assert.ok(cached && cached.isEnriched && cached.needsRefresh === false);
  const quick300 = result.contests.find((c) => c.key === '300_3000');
  assert.ok(quick300);
  assert.equal(quick300.isEnriched, false);
  assert.equal(quick300.contestName, 'Codeforces Round #300 (Div. 2)');
  assert.equal(quick300.totalProblems, 5);
  assert.equal(quick300.ratingConfidence, 'estimating');
  assert.equal(result.canonicalHandle, 'Tester');
});

test('stale or missing contest list is refreshed so new contests get names and durations', async () => {
  const { service, storage } = await loadService();
  await storage.setCachedContestList([{ id: 100, name: 'Old Round', startTimeSeconds: 100, durationSeconds: 7200 }]);
  // List is not stale (fetched 30 min ago) but does not contain contest 999 yet.
  globalThis.localStorage.setItem('cf_contest_list_fetched_at', String(Date.now() - 30 * 60 * 1000));
  await storage.setCachedContestProblemCounts({ 100: 1, 999: 3 });

  let contestListCalls = 0;
  const base = createApiFetch([
    { endpoint: 'user.status', result: [statusSubmission('VIRTUAL', 999, 'A', 'OK', FAR_PAST + 60, FAR_PAST, 1)] },
    { endpoint: 'user.rating', result: [] }
  ]);
  globalThis.fetch = async (url, options) => {
    if (new URL(String(url)).pathname.endsWith('contest.list')) {
      contestListCalls++;
      return jsonResponse([
        { id: 100, name: 'Old Round', startTimeSeconds: 100, durationSeconds: 7200 },
        { id: 999, name: 'Codeforces Round 999 (Div. 3)', startTimeSeconds: FAR_PAST - 10, durationSeconds: 8100, phase: 'FINISHED' }
      ]);
    }
    return base(url, options);
  };

  const result = await service.loadOrDiscoverContests('tester');
  assert.equal(contestListCalls, 1);
  const row = result.contests.find((c) => c.contestId === 999);
  assert.equal(row.contestName, 'Codeforces Round 999 (Div. 3)');
  assert.equal(row.contestType, 'div3');
});

test('cached rows computed with missing data are flagged for refresh but keep their values', async () => {
  const { service } = await loadService();
  const info = { name: 'Codeforces Round 5 (Div. 2)' };
  assert.equal(service.cachedRowNeedsRefresh({ contestId: 5, isEnriched: true, rank: 3, contestName: 'Contest 5' }, info), true);
  assert.equal(service.cachedRowNeedsRefresh({ contestId: 5, isEnriched: true, rank: null, contestName: 'X' }, info), true);
  assert.equal(service.cachedRowNeedsRefresh({ contestId: 5, isEnriched: true, rank: 3, contestName: 'X', ratingPending: true }, info), true);
  assert.equal(service.cachedRowNeedsRefresh({ contestId: 5, isEnriched: true, rank: 3, contestName: 'X', enrichError: true }, info), true);
  assert.equal(service.cachedRowNeedsRefresh({ contestId: 5, isEnriched: true, rank: 3, contestName: 'X', eligibilitySource: 'results' }, info), false);
  // contests whose standings Codeforces won't serve are not retried forever
  assert.equal(service.cachedRowNeedsRefresh({ contestId: 5, isEnriched: true, rank: null, contestName: 'X', rankUnavailable: true }, info), false);
  // gym rows have no rank by design
  assert.equal(service.cachedRowNeedsRefresh({ contestId: 100001, isEnriched: true, rank: null, contestName: 'My Gym' }, null), false);
});

test('enrichVirtualContest simulates CF rank, solved/upsolved state, and rating outputs', async () => {
  const { service, storage } = await loadService();
  await storage.setCachedRatingHistory('tester', [
    { contestId: 1, ratingUpdateTimeSeconds: 100, oldRating: 0, newRating: 1200 }
  ]);
  await storage.setCachedAllSolved('tester', ['100_A', '100_B']);

  const contestMap = new Map([
    [100, { id: 100, name: 'Codeforces Round #100 (Div. 2)', startTimeSeconds: 100, durationSeconds: 7200 }]
  ]);
  const submissions = [
    statusSubmission('VIRTUAL', 100, 'A', 'OK', 1600, 1000) // 10 minutes, score 480
  ];
  const standings = {
    contest: { type: 'CF', name: 'Codeforces Round #100 (Div. 2)', durationSeconds: 7200, phase: 'FINISHED' },
    problems: [{ index: 'A', points: 500 }, { index: 'B', points: 1000 }],
    rows: [
      { rank: 1, points: 500, penalty: 0, party: { participantType: 'CONTESTANT' } },
      { rank: 2, points: 490, penalty: 0, party: { participantType: 'CONTESTANT' } },
      { rank: 3, points: 480, penalty: 0, party: { participantType: 'CONTESTANT' } },
      { rank: 4, points: 470, penalty: 0, party: { participantType: 'CONTESTANT' } }
    ]
  };
  const ratingChanges = [
    { oldRating: 1000, newRating: 1050, rank: 1 },
    { oldRating: 1200, newRating: 1200, rank: 2 },
    { oldRating: 1400, newRating: 1350, rank: 3 }
  ];

  globalThis.fetch = createApiFetch([
    { endpoint: 'contest.standings', result: standings },
    { endpoint: 'contest.ratingChanges', result: ratingChanges }
  ]);

  const result = await service.enrichVirtualContest(100, 1000, submissions, 'tester', contestMap, 'virtual');
  assert.equal(result.rank, 3);
  assert.equal(result.solvedCount, 1);
  assert.equal(result.totalProblems, 2);
  assert.equal(result.upsolvedCount, 1);
  assert.equal(result.unsolvedProblems[0].index, 'B');
  assert.equal(result.unsolvedProblems[0].upsolved, true);
  assert.equal(result.isEnriched, true);
  assert.equal(result.isIneligible, false);
  assert.equal(result.enrichError, false);
  assert.equal(result.ratingPending, false);
  assert.equal(typeof result.performanceRating, 'number');
  assert.equal(result.ratingBefore, 1200);
});

test('enrichVirtualContest marks division-ineligible solo contests without delta', async () => {
  const { service, storage } = await loadService();
  await storage.setCachedRatingHistory('tester', [
    { contestId: 1, ratingUpdateTimeSeconds: 1600000000, oldRating: 0, newRating: 1500 }
  ]);
  await storage.setCachedAllSolved('tester', []);

  const contestMap = new Map([
    [500, { id: 500, name: 'Codeforces Round #500 (Div. 1)', startTimeSeconds: 1700000000, durationSeconds: 7200 }]
  ]);
  // Virtual solve at 10 minutes => 480 points; 6 official contestants did better.
  const rows = [520, 510, 500, 495, 490, 485, 470, 300].map((points) => ({
    points, penalty: 0, party: { participantType: 'CONTESTANT' }
  }));
  rows.push({ points: 999, penalty: 0, party: { participantType: 'VIRTUAL', startTimeSeconds: 1 } }); // ignored
  const standings = {
    contest: { type: 'CF', name: 'Codeforces Round #500 (Div. 1)', durationSeconds: 7200, phase: 'FINISHED' },
    problems: [{ index: 'A', points: 500 }],
    rows
  };
  const ratingChanges = [
    { oldRating: 1900, newRating: 1950, rank: 1 },
    { oldRating: 1800, newRating: 1780, rank: 2 }
  ];
  globalThis.fetch = createApiFetch([
    { endpoint: 'contest.standings', result: standings },
    { endpoint: 'contest.ratingChanges', result: ratingChanges }
  ]);

  const result = await service.enrichVirtualContest(
    500, 1700000100, [statusSubmission('VIRTUAL', 500, 'A', 'OK', 1700000700, 1700000100)],
    'tester', contestMap, 'virtual'
  );
  assert.equal(result.rank, 7);
  assert.equal(result.isIneligible, true);
  assert.equal(result.isUnrated, true);
  assert.equal(result.ratingConfidence, 'unrated');
  assert.equal(result.predictedRatingDelta, null);
  assert.equal(typeof result.performanceRating, 'number');
});

test('simulated ICPC rank breaks ties by penalty and uses the first accepted submission', async () => {
  const { service } = await loadService();
  const summary = {
    contest: { type: 'ICPC', durationSeconds: 7200 },
    problems: [{ index: 'A' }, { index: 'B' }],
    points: [2, 1, 1, 1, 0],
    penalties: [50, 10, 30, 60, 0]
  };
  const subs = [
    // newest first, like the Codeforces API: a later re-submission must not count
    statusSubmission('VIRTUAL', 1, 'A', 'OK', 1000 + 40 * 60, 1000),
    statusSubmission('VIRTUAL', 1, 'A', 'OK', 1000 + 20 * 60, 1000),
    statusSubmission('VIRTUAL', 1, 'A', 'WRONG_ANSWER', 1000 + 5 * 60, 1000)
  ];
  // 1 solved, penalty 20 + 10 = 30 => behind the 2-solve row and the 1-solve/10 row; tie at 30 is not "better".
  assert.equal(service.simulateVirtualRank(summary, subs, 1000, null), 3);
});

test('failed standings request marks the row for retry instead of caching a blank result', async () => {
  const { service, storage } = await loadService();
  await storage.setCachedRatingHistory('tester', []);
  configureApi({ maxAttempts: 1 });
  try {
    globalThis.fetch = async () => { throw new TypeError('network down'); };
    const result = await service.enrichVirtualContest(
      100, 1000, [statusSubmission('VIRTUAL', 100, 'A', 'OK', 1600, 1000)],
      'tester', new Map([[100, { id: 100, name: 'Round', durationSeconds: 7200 }]]), 'virtual'
    );
    assert.equal(result.rank, null);
    assert.equal(result.enrichError, true);
    assert.equal(service.cachedRowNeedsRefresh(result, null), true);
  } finally {
    configureApi({ maxAttempts: 4 });
  }
});

test('explicit Codeforces errors for standings mark rank as unavailable (no endless retries)', async () => {
  const { service, storage } = await loadService();
  await storage.setCachedRatingHistory('tester', []);
  globalThis.fetch = async () => jsonResponse(undefined, { status: 400, ok: false });
  const result = await service.enrichVirtualContest(
    101, 1000, [statusSubmission('VIRTUAL', 101, 'A', 'OK', 1600, 1000)],
    'tester', new Map([[101, { id: 101, name: 'Round', durationSeconds: 7200 }]]), 'virtual'
  );
  assert.equal(result.rank, null);
  assert.equal(result.enrichError, false);
  assert.equal(result.rankUnavailable, true);
  assert.equal(service.cachedRowNeedsRefresh(result, null), false);
});

test('gym contests are treated as unrated without standings/rating fetches', async () => {
  const { service, storage } = await loadService();
  await storage.setCachedRatingHistory('tester', []);
  await storage.setCachedAllSolved('tester', []);
  globalThis.fetch = () => { throw new Error('gym should not fetch standings/ratingChanges'); };

  const result = await service.enrichVirtualContest(
    100001, 1000, [statusSubmission('VIRTUAL', 100001, 'A', 'OK', 1500, 1000)],
    'tester', new Map(), 'virtual'
  );
  assert.equal(result.isUnrated, true);
  assert.equal(result.predictedRatingDelta, null);
  assert.equal(result.ratingConfidence, 'unrated');
  assert.equal(result.rank, null);
  assert.equal(result.contestType, 'gym');
});

const RATED_RANGE_FIXTURES = JSON.parse(readFileSync(new URL('../fixtures/ratedRanges.json', import.meta.url), 'utf8'));

async function enrichThreeWayDiv2(userRating) {
  const { service, storage } = await loadService();
  await storage.setCachedRatingHistory('tester', [
    { contestId: 1, ratingUpdateTimeSeconds: 1600000000, oldRating: 0, newRating: userRating }
  ]);
  await storage.setCachedAllSolved('tester', []);

  // Round 1142: Div. 1, Div. 2 and Div. 3 at the same time; Div. 2 rated for 1600-2099.
  const start = 1766400000;
  const contestMap = new Map([
    [2302, { id: 2302, name: 'Codeforces Round 1142 (Div. 1)', startTimeSeconds: start, durationSeconds: 7200 }],
    [2303, { id: 2303, name: 'Codeforces Round 1142 (Div. 2)', startTimeSeconds: start, durationSeconds: 7200 }],
    [2304, { id: 2304, name: 'Codeforces Round 1142 (Div. 3)', startTimeSeconds: start, durationSeconds: 7200 }]
  ]);
  const standings = {
    contest: { type: 'CF', name: 'Codeforces Round 1142 (Div. 2)', durationSeconds: 7200, phase: 'FINISHED' },
    problems: [{ index: 'A', points: 500 }],
    rows: [500, 490, 470, 300].map((points) => ({ points, penalty: 0, party: { participantType: 'CONTESTANT' } }))
  };
  const ratingChanges = [];
  for (const [rating, count] of RATED_RANGE_FIXTURES[2303].hist) {
    for (let i = 0; i < count; i++) {
      ratingChanges.push({ oldRating: rating, newRating: rating + (i % 2 ? 5 : -5), rank: ratingChanges.length + 1 });
    }
  }
  globalThis.fetch = createApiFetch([
    { endpoint: 'contest.standings', result: standings },
    { endpoint: 'contest.ratingChanges', result: ratingChanges }
  ]);

  return service.enrichVirtualContest(
    2303, start + 86400, [statusSubmission('VIRTUAL', 2303, 'A', 'OK', start + 86400 + 600, start + 86400)],
    'tester', contestMap, 'virtual'
  );
}

test('eligibility comes from contest results when the name rules would be wrong', async () => {
  // Name rules: parallel Div. 2 is rated below 1900, so 1500 would look eligible.
  const low = await enrichThreeWayDiv2(1500);
  assert.equal(low.eligibilitySource, 'results');
  assert.deepEqual(low.ratedRange, { min: 1600, max: 2100 });
  assert.equal(low.isIneligible, true);
  assert.equal(low.predictedRatingDelta, null);
  assert.equal(typeof low.performanceRating, 'number');

  // ...and 2000 would look ineligible.
  const high = await enrichThreeWayDiv2(2000);
  assert.equal(high.eligibilitySource, 'results');
  assert.equal(high.isIneligible, false);
  assert.equal(typeof high.predictedRatingDelta, 'number');
});

test('name-based rules remain the fallback for small or missing results', async () => {
  const { service } = await loadService();
  const base = { contestMap: new Map(), contestId: 1, contestStartTime: 1700000000, contestTime: 1700000000 };
  assert.equal(service.isIneligibleByName({ ...base, contestType: 'div3', contestName: 'Round (Div. 3)', rating: 1600 }), true);
  assert.equal(service.isIneligibleByName({ ...base, contestType: 'div2', contestName: 'Round (Div. 2)', rating: 2000 }), false);
  assert.equal(service.isIneligibleByName({ ...base, contestType: 'div1', contestName: 'Round (Div. 1)', rating: 1800 }), true);
  assert.equal(service.isIneligibleByName({ ...base, contestType: 'combined', contestName: 'Round (Div. 1 + Div. 2)', rating: 800 }), false);
});

test('cached rows without an eligibility source are refreshed once', async () => {
  const { service } = await loadService();
  const row = { contestId: 2303, isEnriched: true, rank: 5, contestName: 'Codeforces Round 1142 (Div. 2)' };
  assert.equal(service.cachedRowNeedsRefresh(row, null), true);
  assert.equal(service.cachedRowNeedsRefresh({ ...row, eligibilitySource: 'name' }, null), false);
  assert.equal(service.cachedRowNeedsRefresh({ ...row, contestId: 100500 }, null), false); // gym
});

test('contests unrated for everyone are not tagged ineligible', async () => {
  const { service, storage } = await loadService();
  await storage.setCachedRatingHistory('tester', [
    { contestId: 1, ratingUpdateTimeSeconds: 1600000000, oldRating: 0, newRating: 1500 }
  ]);
  await storage.setCachedAllSolved('tester', []);
  const name = 'Codeforces Round 1092 (Unrated, Div. 1, Based on THUPC 2026 — Finals)';
  const contestMap = new Map([[2215, { id: 2215, name, startTimeSeconds: 1700000000, durationSeconds: 7200 }]]);
  const standings = {
    contest: { type: 'CF', name, durationSeconds: 7200, phase: 'FINISHED' },
    problems: [{ index: 'A', points: 500 }],
    rows: [500, 300].map((points) => ({ points, penalty: 0, party: { participantType: 'CONTESTANT' } }))
  };
  globalThis.fetch = createApiFetch([
    { endpoint: 'contest.standings', result: standings },
    { endpoint: 'contest.ratingChanges', result: [{ oldRating: 2000, newRating: 2000, rank: 1 }] }
  ]);

  const result = await service.enrichVirtualContest(
    2215, 1700100000, [statusSubmission('VIRTUAL', 2215, 'A', 'OK', 1700100600, 1700100000)],
    'tester', contestMap, 'virtual'
  );
  assert.equal(result.isContestUnrated, true);
  assert.equal(result.isIneligible, false);
  assert.equal(result.isUnrated, true);
  assert.equal(result.predictedRatingDelta, null);

  const base = { contestMap: new Map(), contestId: 2215, contestStartTime: 1, contestTime: 1 };
  assert.equal(service.isIneligibleByName({ ...base, contestType: 'div1', contestName: name, rating: 1500 }), false);
});
