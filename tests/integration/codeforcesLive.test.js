import test from 'node:test';
import assert from 'node:assert/strict';
import { installLocalStorage, installWindow, freshImport } from '../helpers/env.js';

const HANDLE = process.env.VCON_TEST_HANDLE || 'ap2822334';
const RUN_LIVE_TESTS = process.env.VCON_LIVE_TESTS === '1';

async function loadServices() {
  installLocalStorage();
  installWindow();
  const storage = await freshImport('src/services/storageService.js', `-live-storage-${Math.random()}`);
  const api = await freshImport('src/api/codeforcesApi.js', `-live-api-${Math.random()}`);
  const rating = await freshImport('src/services/ratingService.js', `-live-rating-${Math.random()}`);
  const service = await freshImport('src/services/virtualContestService.js', `-live-vcs-${Math.random()}`);
  return { storage, api, rating, service };
}

function cleanSubmission(sub) {
  return {
    author: {
      participantType: sub.author.participantType,
      startTimeSeconds: sub.author.startTimeSeconds,
      members: sub.author.members,
      teamId: sub.author.teamId,
      teamName: sub.author.teamName
    },
    contestId: sub.contestId,
    problem: { index: sub.problem.index, name: sub.problem.name },
    verdict: sub.verdict,
    creationTimeSeconds: sub.creationTimeSeconds,
    passedTestCount: sub.passedTestCount || 0
  };
}

test('live Codeforces APIs return a usable dataset for ap2822334', { skip: !RUN_LIVE_TESTS }, async () => {
  const { api } = await loadServices();

  const info = await api.getUserInfo(HANDLE);
  assert.equal(info.handle, HANDLE);
  assert.ok(info.rating >= 0);

  const history = await api.getUserRating(HANDLE);
  assert.ok(history.length > 1);
  assert.ok(history.every((entry) => typeof entry.contestId === 'number'));

  const status = await api.getUserStatus(HANDLE);
  assert.ok(status.length > 100);
  assert.ok(status.some((sub) => sub.author.participantType === 'VIRTUAL'));

  const contestList = await api.getContestList();
  assert.ok(contestList.length > 100);
  assert.ok(contestList.some((c) => c.id === history[0].contestId));
});

test('live rating prediction is close to Codeforces actual for ap2822334 history', { skip: !RUN_LIVE_TESTS }, async () => {
  const { api, storage, rating } = await loadServices();
  const history = await api.getUserRating(HANDLE);
  await storage.setCachedRatingHistory(HANDLE, history);

  // Sample a few contests across the history. Exact match is not guaranteed because
  // the extension uses a local Elo implementation, but it should be in the same ballpark.
  const sampleIndexes = [0, 1, 5, 10, 20, 40, history.length - 1].filter((i) => i >= 0 && i < history.length);
  for (const idx of sampleIndexes) {
    const entry = history[idx];
    const changes = await api.getContestRatingChanges(entry.contestId);
    await storage.setCachedContestRatingChanges(
      entry.contestId,
      changes.map((rc) => ({ oldRating: rc.oldRating, newRating: rc.newRating, rank: rc.rank }))
    );

    const prediction = await rating.predictRatingDelta(
      HANDLE,
      entry.contestId,
      entry.rank,
      entry.ratingUpdateTimeSeconds - 1 // before this contest is applied
    );

    const actualDelta = entry.newRating - entry.oldRating;
    assert.equal(prediction.ratingBefore, entry.oldRating);
    assert.equal(prediction.confidence, 'high');
    assert.equal(typeof prediction.delta, 'number');
    // Allow tolerance: the implementation is an approximation of CF's internal rating engine.
    assert.ok(
      Math.abs(prediction.delta - actualDelta) <= 60,
      `contest ${entry.contestId} (${entry.contestName}): predicted ${prediction.delta}, actual ${actualDelta}`
    );
  }
});

test('live discovery/enrichment builds a complete virtual contest row for ap2822334', { skip: !RUN_LIVE_TESTS }, async () => {
  const { api, storage, rating, service } = await loadServices();
  const handle = HANDLE;

  const [history, status, contestList] = await Promise.all([
    api.getUserRating(handle),
    api.getUserStatus(handle),
    api.getContestList()
  ]);

  await storage.setCachedRatingHistory(handle, history);
  await storage.setCachedContestList(contestList);
  await storage.setCachedAllSolved(handle, status
    .filter((sub) => sub.verdict === 'OK' && sub.problem?.index)
    .map((sub) => `${sub.contestId}_${sub.problem.index}`));

  const groups = await service.discoverVirtualContests(handle);
  assert.ok(groups.length > 0);

  const contestMap = new Map(contestList.map((c) => [c.id, c]));
  const nowSeconds = Math.floor(Date.now() / 1000);
  const candidate = groups
    .filter((group) => group.contestId < 100000 && !group.isTeam)
    .sort((a, b) => a.virtualStartTime - b.virtualStartTime)
    .find((group) => {
      const contest = contestMap.get(group.contestId);
      return contest && group.virtualStartTime + (contest.durationSeconds || 0) < nowSeconds;
    });

  assert.ok(candidate, 'expected at least one finished non-gym virtual contest for the test handle');

  const enriched = await service.enrichVirtualContest(
    candidate.contestId,
    candidate.virtualStartTime,
    (candidate.submissions || []).map(cleanSubmission),
    handle,
    contestMap,
    candidate.participationType,
    { isTeam: candidate.isTeam || false, teamName: candidate.teamName || null, teamMembers: candidate.teamMembers || [] }
  );

  assert.equal(enriched.isEnriched, true);
  assert.equal(enriched.contestId, candidate.contestId);
  assert.equal(enriched.virtualStartTime, candidate.virtualStartTime);
  assert.ok(typeof enriched.contestName === 'string' && enriched.contestName.length > 0);
  assert.ok(enriched.totalProblems >= 1);
  assert.ok(enriched.solvedCount >= 0);
  assert.ok(enriched.rank === null || enriched.rank >= 1);
  assert.ok(
    ['high', 'estimated', 'unrated', 'unknown'].includes(enriched.ratingConfidence),
    `unexpected confidence: ${enriched.ratingConfidence}`
  );

  if (enriched.rank > 0 && !enriched.isIneligible && !enriched.isUnrated) {
    assert.equal(typeof enriched.performanceRating, 'number');
    const perfFromService = await rating.getPerformanceRating(
      candidate.contestId,
      enriched.rank,
      candidate.virtualStartTime
    );
    if (perfFromService != null) {
      assert.equal(enriched.performanceRating, perfFromService);
    }
  }
});
