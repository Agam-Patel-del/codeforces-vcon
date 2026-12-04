import test from 'node:test';
import assert from 'node:assert/strict';
import { installLocalStorage, freshImport } from '../helpers/env.js';

async function loadServices() {
  installLocalStorage();
  const storage = await freshImport('src/services/storageService.js', `-rs-storage-${Math.random()}`);
  const rating = await freshImport('src/services/ratingService.js', `-rs-rating-${Math.random()}`);
  return { storage, rating };
}

test('getRatingAtTime uses rating history and modern/legacy defaults', async () => {
  const { storage, rating } = await loadServices();
  const handle = 'ap2822334';
  await storage.setCachedRatingHistory(handle, [
    { contestId: 1, ratingUpdateTimeSeconds: 1000, oldRating: 0, newRating: 1200 },
    { contestId: 2, ratingUpdateTimeSeconds: 2000, oldRating: 1200, newRating: 1300 }
  ]);

  assert.equal(await rating.getRatingAtTime(handle, 500), 1500); // before any contest, legacy-era timestamp => 1500 default
  assert.equal(await rating.getRatingAtTime(handle, 1000), 1200);
  assert.equal(await rating.getRatingAtTime(handle, 1500), 1200);
  assert.equal(await rating.getRatingAtTime(handle, 2000), 1300);

  // legacy timestamp before modern system should default to 1500 when no history
  const { storage: s2, rating: r2 } = await loadServices();
  assert.equal(await r2.getRatingAtTime('nouser', 1500000000), 1500);
  assert.equal(await r2.getRatingAtTime('nouser', 1700000000), 0);
});

test('predictRatingDelta computes displayed delta from cached rating changes', async () => {
  const { storage, rating } = await loadServices();
  const handle = 'tester';
  const contestId = 999;
  const virtualStartTime = 1700000000; // modern system

  // 1 rated contest before this virtual contest => internal = displayed + 900
  await storage.setCachedRatingHistory(handle, [
    { contestId: 100, ratingUpdateTimeSeconds: 1600000000, oldRating: 0, newRating: 1200 }
  ]);
  // symmetric field around 1200 internal; use actual newRating==oldRating? no, need real changes
  await storage.setCachedContestRatingChanges(contestId, [
    { oldRating: 1000, newRating: 1100, rank: 1 },
    { oldRating: 1200, newRating: 1200, rank: 2 },
    { oldRating: 1400, newRating: 1300, rank: 3 }
  ]);

  const result = await rating.predictRatingDelta(handle, contestId, 2, virtualStartTime);
  assert.equal(result.confidence, 'high');
  assert.equal(result.ratingBefore, 1200);
  assert.equal(typeof result.delta, 'number');
  assert.equal(result.newRating, result.ratingBefore + result.delta);
  assert.equal(typeof result.performanceRating, 'number');
});

test('predictRatingDelta returns unrated when contest has no real rating changes', async () => {
  const { storage, rating } = await loadServices();
  await storage.setCachedRatingHistory('u', [
    { contestId: 1, ratingUpdateTimeSeconds: 100, oldRating: 0, newRating: 1500 }
  ]);
  await storage.setCachedContestRatingChanges(500, [
    { oldRating: 1500, newRating: 1500, rank: 1 },
    { oldRating: 1600, newRating: 1600, rank: 2 }
  ]);
  const result = await rating.predictRatingDelta('u', 500, 1, 1700000000);
  assert.deepEqual(result, { delta: null, newRating: 1500, confidence: 'unrated', ratingBefore: 1500, performanceRating: null });
});

test('getPerformanceRating uses cached rating changes and returns number', async () => {
  const { storage, rating } = await loadServices();
  await storage.setCachedContestRatingChanges(777, [
    { oldRating: 1000, newRating: 1100, rank: 1 },
    { oldRating: 1500, newRating: 1500, rank: 2 },
    { oldRating: 2000, newRating: 1900, rank: 3 }
  ]);
  const perf = await rating.getPerformanceRating(777, 1, 1700000000);
  assert.equal(perf, 4000); // rank 1 anchor
  const perf2 = await rating.getPerformanceRating(777, 2, 1700000000);
  assert.equal(typeof perf2, 'number');
});
