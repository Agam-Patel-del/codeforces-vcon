import test from 'node:test';
import assert from 'node:assert/strict';
import {
  installLocalStorage,
  freshImport,
  createApiFetch
} from '../helpers/env.js';

async function loadService() {
  installLocalStorage();
  return freshImport('src/services/virtualContestService.js', `-vcs-${Math.random()}`);
}

function statusSubmission(participantType, contestId, index, verdict, creationTimeSeconds, startTimeSeconds) {
  return {
    author: { participantType, startTimeSeconds },
    contestId,
    problem: { index, name: `Problem ${index}` },
    verdict,
    creationTimeSeconds,
    passedTestCount: verdict === 'OK' ? 0 : 1
  };
}

test('discoverVirtualContests groups VIRTUAL/OUT_OF_COMPETITION submissions by contest and start time', async () => {
  const service = await loadService();
  const status = [
    statusSubmission('VIRTUAL', 100, 'A', 'OK', 1200, 1000),
    statusSubmission('VIRTUAL', 100, 'B', 'WRONG_ANSWER', 1300, 1000),
    statusSubmission('OUT_OF_COMPETITION', 200, 'C', 'OK', 2500, 2000),
    statusSubmission('CONTESTANT', 300, 'A', 'OK', 3500, 3000)
  ];
  globalThis.fetch = createApiFetch([{ endpoint: 'user.status', result: status }]);

  const groups = await service.discoverVirtualContests('tester');
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.key ?? `${g.contestId}_${g.virtualStartTime}`), ['100_1000', '200_2000']);
  assert.equal(groups[0].submissions.length, 2);
  assert.equal(groups[0].participationType, 'virtual');
  assert.equal(groups[1].participationType, 'unrated');
});

test('loadOrDiscoverContests creates quick contests, skips unfinished, and keeps enriched cache', async () => {
  const service = await loadService();
  installLocalStorage();
  const storage = await freshImport('src/services/storageService.js', `-vcs-storage-${Math.random()}`);

  const enriched = {
    key: '100_1000', contestId: 100, contestName: 'Cached Contest', virtualStartTime: 1000,
    rank: 4, isEnriched: true, contestDurationSeconds: 7200
  };
  await storage.setCachedVirtualContests('tester', [enriched]);
  await storage.setCachedContestList([
    { id: 100, name: 'Codeforces Round #100 (Div. 2)', startTimeSeconds: 100, durationSeconds: 7200 },
    { id: 200, name: 'Codeforces Round #200 (Div. 2)', startTimeSeconds: 200, durationSeconds: 7200 }
  ]);
  await storage.setCachedContestProblemCounts({ 100: 2, 200: 1 });

  const status = [
    statusSubmission('VIRTUAL', 100, 'A', 'OK', 1200, 1000),
    statusSubmission('VIRTUAL', 200, 'A', 'OK', Math.floor(Date.now() / 1000) - 10, Math.floor(Date.now() / 1000) - 20),
    statusSubmission('VIRTUAL', 300, 'A', 'OK', 4000, 3000)
  ];
  globalThis.fetch = createApiFetch([
    { endpoint: 'user.status', result: status },
    { endpoint: 'user.rating', result: [] }
  ]);

  const result = await service.loadOrDiscoverContests('tester');
  assert.equal(result.contests.length, 2); // unfinished contest 200 skipped
  assert.ok(result.contests.some((c) => c.key === '100_1000' && c.isEnriched));
  const quick300 = result.contests.find((c) => c.key === '300_3000');
  assert.ok(quick300);
  assert.equal(quick300.isEnriched, false);
  assert.equal(quick300.contestName, 'Contest 300');
  assert.equal(quick300.ratingConfidence, 'estimating');
});

test('enrichVirtualContest simulates CF rank, solved/upsolved state, and rating outputs', async () => {
  const service = await loadService();
  installLocalStorage();
  const storage = await freshImport('src/services/storageService.js', `-vcs-storage2-${Math.random()}`);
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
    contest: { type: 'CF', name: 'Codeforces Round #100 (Div. 2)', durationSeconds: 7200 },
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
  assert.equal(typeof result.performanceRating, 'number');
  assert.equal(result.ratingBefore, 1200);
});

test('enrichVirtualContest marks division-ineligible solo contests without delta', async () => {
  const service = await loadService();
  installLocalStorage();
  const storage = await freshImport('src/services/storageService.js', `-vcs-storage3-${Math.random()}`);
  await storage.setCachedRatingHistory('tester', [
    { contestId: 1, ratingUpdateTimeSeconds: 1600000000, oldRating: 0, newRating: 1500 }
  ]);
  await storage.setCachedAllSolved('tester', []);

  const contestMap = new Map([
    [500, { id: 500, name: 'Codeforces Round #500 (Div. 1)', startTimeSeconds: 1700000000, durationSeconds: 7200 }]
  ]);
  const standings = {
    contest: { type: 'CF', name: 'Codeforces Round #500 (Div. 1)', durationSeconds: 7200 },
    problems: [{ index: 'A', points: 500 }],
    rows: [
      { rank: 7, points: 500, penalty: 10, party: { participantType: 'VIRTUAL', startTimeSeconds: 1700000100 } }
    ]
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

test('gym contests are treated as unrated without standings/rating fetches', async () => {
  const service = await loadService();
  installLocalStorage();
  const storage = await freshImport('src/services/storageService.js', `-vcs-storage4-${Math.random()}`);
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
