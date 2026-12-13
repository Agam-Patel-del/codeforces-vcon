import test from 'node:test';
import assert from 'node:assert/strict';
import { installLocalStorage, freshImport, createApiFetch } from '../helpers/env.js';
import { configureApi } from '../../src/api/codeforcesApi.js';
import { computeRatingSummary } from '../../src/utils/ratingCalculator.js';

configureApi({ minIntervalMs: 0, retryBaseDelayMs: 1 });

async function loadServices() {
  installLocalStorage();
  const storage = await freshImport('src/services/storageService.js', `-rs-storage-${Math.random()}`);
  const rating = await freshImport('src/services/ratingService.js', `-rs-rating-${Math.random()}`);
  await storage.storageReady();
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

  const { storage: s2, rating: r2 } = await loadServices();
  await s2.setCachedRatingHistory('nouser', []);
  assert.equal(await r2.getRatingAtTime('nouser', 1500000000), 1500);
  assert.equal(await r2.getRatingAtTime('nouser', 1700000000), 0);
});

test('predictRatingDelta computes displayed delta from a cached rating summary', async () => {
  const { storage, rating } = await loadServices();
  const handle = 'tester';
  const contestId = 999;
  const virtualStartTime = 1700000000; // modern system

  await storage.setCachedRatingHistory(handle, [
    { contestId: 100, ratingUpdateTimeSeconds: 1600000000, oldRating: 0, newRating: 1200 }
  ]);
  await storage.setCachedRatingSummary(contestId, computeRatingSummary([
    { oldRating: 1000, newRating: 1100, rank: 1 },
    { oldRating: 1200, newRating: 1200, rank: 2 },
    { oldRating: 1400, newRating: 1300, rank: 3 }
  ]));

  const result = await rating.predictRatingDelta(handle, contestId, 2, virtualStartTime);
  assert.equal(result.confidence, 'high');
  assert.equal(result.ratingBefore, 1200);
  assert.equal(typeof result.delta, 'number');
  assert.equal(result.newRating, result.ratingBefore + result.delta);
  assert.equal(typeof result.performanceRating, 'number');
  assert.equal(result.pending, false);
});

test('predictRatingDelta returns unrated when contest has no real rating changes', async () => {
  const { storage, rating } = await loadServices();
  await storage.setCachedRatingHistory('u', [
    { contestId: 1, ratingUpdateTimeSeconds: 100, oldRating: 0, newRating: 1500 }
  ]);
  await storage.setCachedRatingSummary(500, computeRatingSummary([
    { oldRating: 1500, newRating: 1500, rank: 1 },
    { oldRating: 1600, newRating: 1600, rank: 2 }
  ]));
  const result = await rating.predictRatingDelta('u', 500, 1, 1700000000);
  assert.deepEqual(result, { delta: null, newRating: 1500, confidence: 'unrated', ratingBefore: 1500, performanceRating: null, pending: false });
});

test('getPerformanceRating uses cached summary; rank 1 is computed, not a fixed anchor', async () => {
  const { storage, rating } = await loadServices();
  await storage.setCachedRatingSummary(777, computeRatingSummary([
    { oldRating: 1000, newRating: 1100, rank: 1 },
    { oldRating: 1500, newRating: 1500, rank: 2 },
    { oldRating: 2000, newRating: 1900, rank: 3 }
  ]));
  const perf1 = await rating.getPerformanceRating(777, 1, 1700000000);
  const perf2 = await rating.getPerformanceRating(777, 2, 1700000000);
  assert.equal(typeof perf1, 'number');
  assert.equal(typeof perf2, 'number');
  assert.ok(perf1 > perf2);
});

test('empty rating changes for a recently finished contest are pending and not cached', async () => {
  const { storage, rating } = await loadServices();
  await storage.setCachedRatingHistory('u', []);
  globalThis.fetch = createApiFetch([{ endpoint: 'contest.ratingChanges', result: [] }]);

  const recentEnd = Math.floor(Date.now() / 1000) - 3600;
  const recent = await rating.predictRatingDelta('u', 4242, 10, recentEnd - 7200, { contestEndTime: recentEnd });
  assert.equal(recent.pending, true);
  assert.equal(recent.delta, null);
  assert.equal(await storage.getCachedRatingSummary(4242), undefined);

  const oldEnd = Math.floor(Date.now() / 1000) - 30 * 24 * 3600;
  const old = await rating.predictRatingDelta('u', 4343, 10, oldEnd - 7200, { contestEndTime: oldEnd });
  assert.equal(old.pending, false);
  assert.equal(old.confidence, 'unrated');
  assert.ok(await storage.getCachedRatingSummary(4343));
});
