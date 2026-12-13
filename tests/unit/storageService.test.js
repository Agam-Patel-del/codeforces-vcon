import test from 'node:test';
import assert from 'node:assert/strict';
import { installLocalStorage, installChrome, freshImport } from '../helpers/env.js';

async function loadStorage() {
  const storage = await freshImport('src/services/storageService.js', `-storage-${Math.random()}`);
  await storage.storageReady();
  return storage;
}

test('storage service persists values and purges obsolete keys (localStorage fallback)', async () => {
  const local = installLocalStorage({ cf_legacy_key: JSON.stringify('delete-me'), keep_this: 'x' });
  const storage = await loadStorage();

  // obsolete cf_* keys are purged, foreign keys are left alone
  assert.equal(local.getItem('cf_legacy_key'), null);
  assert.equal(local.getItem('keep_this'), 'x');
  assert.equal(JSON.parse(local.getItem('cf_schema_version')), storage.SCHEMA_VERSION);

  await storage.setHandle('ap2822334');
  assert.equal(await storage.getHandle(), 'ap2822334');

  await storage.setCachedContestList([{ id: 1, name: 'Contest 1' }]);
  assert.deepEqual(await storage.getCachedContestList(), [{ id: 1, name: 'Contest 1' }]);
  assert.ok(Date.now() - (await storage.getContestListFetchedAt()) < 5000);

  await storage.setCachedGymMetadataItem(100001, { name: 'Gym', startTimeSeconds: 1, durationSeconds: 7200 });
  assert.deepEqual(await storage.getCachedGymMetadata(), { 100001: { name: 'Gym', startTimeSeconds: 1, durationSeconds: 7200 } });

  await storage.setCachedVirtualContests('ap2822334', [{ key: '1_10' }]);
  assert.deepEqual(await storage.getCachedVirtualContests('ap2822334'), [{ key: '1_10' }]);
  // handles are case-insensitive
  assert.deepEqual(await storage.getCachedVirtualContests('AP2822334'), [{ key: '1_10' }]);

  await storage.setCachedRatingHistory('ap2822334', [{ contestId: 1, newRating: 1200 }]);
  assert.deepEqual(await storage.getCachedRatingHistory('ap2822334'), [{ contestId: 1, newRating: 1200 }]);

  await storage.setCachedAllSolved('ap2822334', ['1_A', '1_B']);
  assert.deepEqual(await storage.getCachedAllSolved('ap2822334'), ['1_A', '1_B']);

  await storage.setCachedUserSubmissions('ap2822334', { watermark: 5, participations: [] });
  assert.deepEqual(await storage.getCachedUserSubmissions('ap2822334'), { watermark: 5, participations: [] });

  await storage.setAuthHandle('auth-handle');
  await storage.setAuthClass('user-red');
  assert.equal(await storage.getAuthHandle(), 'auth-handle');
  assert.equal(await storage.getAuthClass(), 'user-red');

  const summary = { count: 2, hasRealChanges: true, zeroCount: 0, hist: [[1000, 1], [1200, 1]], adjustments: { 1400: -1, 1500: -1 } };
  await storage.setCachedRatingSummary(1, summary);
  assert.deepEqual(await storage.getCachedRatingSummary(1), summary);

  await storage.setCachedContestProblemCounts({ 1: 5 });
  assert.deepEqual(await storage.getCachedContestProblemCounts(), { 1: 5 });

  await storage.setLastSyncTime(1234);
  assert.equal(await storage.getLastSyncTime(), 1234);

  await storage.clearCache();
  assert.equal(await storage.getHandle(), undefined);
  assert.equal(await storage.getCachedVirtualContests('ap2822334'), undefined);
});

test('schema v4 data is migrated to per-handle keys and legacy blobs are dropped', async () => {
  const local = installLocalStorage({
    cf_handle: JSON.stringify('Tourist'),
    cf_handle_lru: JSON.stringify(['Tourist', 'tourist', 'Petr']),
    cf_virtual_contests_v4: JSON.stringify({ Tourist: [{ key: '1_1', rank: 3 }], Petr: [{ key: '2_2', rank: 1 }] }),
    cf_rating_history: JSON.stringify({ Tourist: [{ contestId: 1, newRating: 3500 }] }),
    cf_all_solved: JSON.stringify({ Petr: ['2_A'] }),
    cf_rating_changes_v4: JSON.stringify({ 1: [{ oldRating: 1500, newRating: 1510, rank: 1 }] }),
    cf_official_solves: JSON.stringify({}),
    cf_performance_ratings_v4: JSON.stringify({})
  });
  const storage = await loadStorage();

  assert.deepEqual(await storage.getCachedVirtualContests('tourist'), [{ key: '1_1', rank: 3 }]);
  assert.deepEqual(await storage.getCachedVirtualContests('PETR'), [{ key: '2_2', rank: 1 }]);
  assert.deepEqual(await storage.getCachedRatingHistory('Tourist'), [{ contestId: 1, newRating: 3500 }]);
  assert.deepEqual(await storage.getCachedAllSolved('petr'), ['2_A']);
  assert.equal(await storage.getHandle(), 'Tourist');

  for (const legacy of ['cf_virtual_contests_v4', 'cf_rating_history', 'cf_all_solved', 'cf_rating_changes_v4', 'cf_official_solves', 'cf_performance_ratings_v4']) {
    assert.equal(local.getItem(legacy), null, `${legacy} should be removed`);
  }
  assert.deepEqual(JSON.parse(local.getItem('cf_handle_lru')), ['tourist', 'petr']);
});

test('touchHandle keeps an LRU and evicts every per-handle key of the oldest non-primary handle', async () => {
  installLocalStorage();
  const storage = await loadStorage();

  await storage.setCachedVirtualContests('primary', [{ key: 'p' }]);
  await storage.setHandle('primary');
  for (let i = 0; i < 30; i++) {
    await storage.touchHandle(`h${i}`);
    await storage.setCachedVirtualContests(`h${i}`, [{ key: `k${i}` }]);
    await storage.setCachedAllSolved(`h${i}`, [`${i}_A`]);
    await storage.setCachedUserSubmissions(`h${i}`, { watermark: i, participations: [] });
  }

  assert.deepEqual(await storage.getCachedVirtualContests('primary'), [{ key: 'p' }]);
  assert.deepEqual(await storage.getCachedVirtualContests('h29'), [{ key: 'k29' }]);

  const lru = JSON.parse(globalThis.localStorage.getItem('cf_handle_lru'));
  assert.ok(lru.length <= storage.MAX_CACHED_HANDLES);
  assert.ok(lru.includes('primary'));
  assert.ok(lru.includes('h29'));
  assert.ok(!lru.includes('h0'));

  // All data of evicted handles is gone (including solved list / submissions).
  assert.equal(await storage.getCachedVirtualContests('h0'), undefined);
  assert.deepEqual(await storage.getCachedAllSolved('h0'), []);
  assert.equal(await storage.getCachedUserSubmissions('h0'), undefined);

  // Reads do not touch the LRU anymore.
  const before = globalThis.localStorage.getItem('cf_handle_lru');
  await storage.getCachedVirtualContests('h5');
  assert.equal(globalThis.localStorage.getItem('cf_handle_lru'), before);
});

test('concurrent merges into the same handle never lose rows', async () => {
  installLocalStorage();
  const storage = await loadStorage();
  await Promise.all(
    Array.from({ length: 20 }, (_, i) => storage.mergeCachedVirtualContests('racer', [{ key: `k${i}`, i }]))
  );
  const rows = await storage.getCachedVirtualContests('racer');
  assert.equal(rows.length, 20);
});

test('chrome.storage.local adapter is used when available', async () => {
  const { chrome } = installChrome();
  const storage = await loadStorage();
  await storage.setHandle('chrome-user');
  assert.equal(await storage.getHandle(), 'chrome-user');
  const raw = await new Promise((r) => chrome.storage.local.get(['cf_handle'], r));
  assert.equal(raw.cf_handle, 'chrome-user');
});
