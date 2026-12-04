import test from 'node:test';
import assert from 'node:assert/strict';
import { installLocalStorage, installChrome, freshImport } from '../helpers/env.js';

async function loadStorage() {
  return freshImport('src/services/storageService.js', `-storage-${Math.random()}`);
}

test('storage service persists and version-purges legacy keys (localStorage fallback)', async () => {
  const local = installLocalStorage({ cf_legacy_key: 'delete-me', keep_this: 'x' });
  const storage = await loadStorage();

  // legacy cf_* keys are purged on module load
  assert.equal(local.getItem('cf_legacy_key'), null);
  assert.equal(local.getItem('keep_this'), 'x');

  await storage.setHandle('ap2822334');
  assert.equal(await storage.getHandle(), 'ap2822334');

  await storage.setCachedContestList([{ id: 1, name: 'Contest 1' }]);
  assert.deepEqual(await storage.getCachedContestList(), [{ id: 1, name: 'Contest 1' }]);

  await storage.setCachedGymMetadataItem(100001, { name: 'Gym', startTimeSeconds: 1, durationSeconds: 7200 });
  assert.deepEqual(await storage.getCachedGymMetadata(), { 100001: { name: 'Gym', startTimeSeconds: 1, durationSeconds: 7200 } });

  await storage.setCachedVirtualContests('ap2822334', [{ key: '1_10' }]);
  assert.deepEqual(await storage.getCachedVirtualContests('ap2822334'), [{ key: '1_10' }]);

  await storage.setCachedRatingHistory('ap2822334', [{ contestId: 1, newRating: 1200 }]);
  assert.deepEqual(await storage.getCachedRatingHistory('ap2822334'), [{ contestId: 1, newRating: 1200 }]);

  await storage.setCachedOfficialSolves('ap2822334', ['1_A']);
  assert.deepEqual(await storage.getCachedOfficialSolves('ap2822334'), ['1_A']);

  await storage.setCachedAllSolved('ap2822334', ['1_A', '1_B']);
  assert.deepEqual(await storage.getCachedAllSolved('ap2822334'), ['1_A', '1_B']);

  await storage.setAuthHandle('auth-handle');
  await storage.setAuthClass('user-red');
  assert.equal(await storage.getAuthHandle(), 'auth-handle');
  assert.equal(await storage.getAuthClass(), 'user-red');

  await storage.setCachedContestRatingChanges(1, [{ rank: 1, oldRating: 1000, newRating: 1100 }]);
  assert.deepEqual(await storage.getCachedContestRatingChanges(1), [{ rank: 1, oldRating: 1000, newRating: 1100 }]);

  await storage.setCachedContestProblemCounts({ 1: 5 });
  assert.deepEqual(await storage.getCachedContestProblemCounts(), { 1: 5 });

  await storage.setCachedPerformanceRating(1, 2, 1500);
  assert.equal(await storage.getCachedPerformanceRating(1, 2), 1500);

  await storage.setLastSyncTime(1234);
  assert.equal(await storage.getLastSyncTime(), 1234);

  await storage.clearCache();
  assert.equal(await storage.getHandle(), undefined);
});

test('LRU updates when contests are read and evicts oldest non-primary when over cap', async () => {
  installLocalStorage();
  const storage = await loadStorage();

  await storage.setCachedVirtualContests('primary', [{ key: 'p' }]);
  await storage.setHandle('primary');
  for (let i = 0; i < 30; i++) {
    // Reads are what update the LRU in storageService.
    await storage.getCachedVirtualContests(`h${i}`);
    await storage.setCachedVirtualContests(`h${i}`, [{ key: `k${i}` }]);
  }

  // primary is protected
  assert.deepEqual(await storage.getCachedVirtualContests('primary'), [{ key: 'p' }]);
  // recently used handles remain
  assert.deepEqual(await storage.getCachedVirtualContests('h29'), [{ key: 'k29' }]);

  const lru = JSON.parse(globalThis.localStorage.getItem('cf_handle_lru'));
  assert.ok(Array.isArray(lru));
  assert.ok(lru.length <= 25);
  assert.ok(lru.includes('primary'));
  assert.ok(lru.includes('h29'));
  assert.ok(!lru.includes('h0'));

  // oldest non-primary entries are evicted once the LRU is full
  // (reading h0 would re-add it to LRU, so inspect raw storage instead)
  const raw = JSON.parse(globalThis.localStorage.getItem('cf_virtual_contests_v4'));
  assert.equal(raw.h0, undefined);
  assert.deepEqual(raw.h29, [{ key: 'k29' }]);
  assert.deepEqual(raw.primary, [{ key: 'p' }]);
});

test('chrome.storage.local adapter is used when available', async () => {
  const { chrome } = installChrome();
  const storage = await loadStorage();
  await storage.setHandle('chrome-user');
  assert.equal(await storage.getHandle(), 'chrome-user');
  const raw = await new Promise((r) => chrome.storage.local.get(['cf_handle'], r));
  assert.equal(raw.cf_handle, 'chrome-user');
});
