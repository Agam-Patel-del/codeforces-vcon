import test from 'node:test';
import assert from 'node:assert/strict';
import { installLocalStorage, freshImport, jsonResponse } from '../helpers/env.js';
import { configureApi } from '../../src/api/codeforcesApi.js';
import { resetServiceMemory } from '../../src/services/virtualContestService.js';

configureApi({ minIntervalMs: 0, retryBaseDelayMs: 1 });

const T0 = 1700000000;

function sub(id, contestId, index, verdict, minute) {
  return {
    id,
    contestId,
    creationTimeSeconds: T0 + contestId * 10000 + minute * 60,
    verdict,
    passedTestCount: verdict === 'OK' ? 0 : 1,
    problem: { index, name: `P${index}` },
    author: { participantType: 'VIRTUAL', startTimeSeconds: T0 + contestId * 10000, members: [{ handle: 'Tester' }] }
  };
}

function fakeCodeforces({ standingsDelayMs = 0 } = {}) {
  const calls = {};
  const status = [sub(3, 2, 'A', 'OK', 10), sub(2, 1, 'B', 'OK', 30), sub(1, 1, 'A', 'OK', 5)];
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    const endpoint = u.pathname.replace('/api/', '');
    calls[endpoint] = (calls[endpoint] || 0) + 1;
    switch (endpoint) {
      case 'user.status': return jsonResponse(status);
      case 'user.rating': return jsonResponse([{ contestId: 9, ratingUpdateTimeSeconds: 1600000000, oldRating: 0, newRating: 1500 }]);
      case 'contest.list': return jsonResponse([1, 2].map((id) => ({
        id, name: `Codeforces Round ${id} (Div. 2)`, startTimeSeconds: T0 - 1e6, durationSeconds: 7200, phase: 'FINISHED'
      })));
      case 'problemset.problems': return jsonResponse({ problems: [{ contestId: 1 }, { contestId: 1 }, { contestId: 2 }] });
      case 'contest.standings': {
        if (standingsDelayMs) await new Promise((r) => setTimeout(r, standingsDelayMs));
        const id = Number(u.searchParams.get('contestId'));
        return jsonResponse({
          contest: { id, name: `Codeforces Round ${id} (Div. 2)`, type: 'CF', phase: 'FINISHED', durationSeconds: 7200 },
          problems: [{ index: 'A', name: 'PA', points: 500 }, { index: 'B', name: 'PB', points: 1000 }],
          rows: [1400, 900, 450, 100].map((points) => ({ points, penalty: 0, party: { participantType: 'CONTESTANT' } }))
        });
      }
      case 'contest.ratingChanges': return jsonResponse([
        { oldRating: 1300, newRating: 1350, rank: 1 },
        { oldRating: 1500, newRating: 1490, rank: 2 },
        { oldRating: 1700, newRating: 1650, rank: 3 },
        { oldRating: 1200, newRating: 1210, rank: 4 }
      ]);
      default: throw new Error(`Unexpected endpoint ${endpoint}`);
    }
  };
  return { fetchImpl, calls };
}

async function waitFor(predicate, timeoutMs = 5000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function loadStore() {
  installLocalStorage();
  resetServiceMemory(null);
  const store = await freshImport('src/services/contestStore.js', `-store-${Math.random()}`);
  return store;
}

const allEnriched = (store) => {
  const { contests, syncing } = store.getSnapshot();
  return contests.length === 2 && !syncing && contests.every((c) => c.isEnriched && !c.needsRefresh);
};

test('loading a handle discovers and enriches every contest', async () => {
  const store = await loadStore();
  const cf = fakeCodeforces();
  globalThis.fetch = cf.fetchImpl;

  await store.loadHandle('tester');
  await waitFor(() => allEnriched(store));
  const { contests, handle } = store.getSnapshot();
  assert.equal(handle, 'Tester'); // canonical capitalisation from Codeforces
  assert.ok(contests.every((c) => typeof c.rank === 'number'));
  assert.ok(contests.every((c) => typeof c.predictedRatingDelta === 'number'));
});

test('Force Refresh re-enriches every row (rows no longer stay blank)', async () => {
  const store = await loadStore();
  const cf = fakeCodeforces();
  globalThis.fetch = cf.fetchImpl;

  await store.loadHandle('tester');
  await waitFor(() => allEnriched(store));
  const statusBefore = cf.calls['user.status'];

  let sawResetRows = false;
  const unsubscribe = store.subscribe(() => {
    const { contests } = store.getSnapshot();
    if (contests.length === 2 && contests.every((c) => !c.isEnriched)) sawResetRows = true;
  });
  await store.forceRefresh();
  await waitFor(() => allEnriched(store));
  unsubscribe();

  assert.ok(sawResetRows, 'force refresh should rebuild rows from scratch');
  assert.equal(cf.calls['user.status'], statusBefore + 1, 'full submission history is re-downloaded');
  assert.ok(store.getSnapshot().contests.every((c) => typeof c.rank === 'number'));
});

test('rows that are not enriched yet are still found (details page / back navigation)', async () => {
  const store = await loadStore();
  const cf = fakeCodeforces({ standingsDelayMs: 300 });
  globalThis.fetch = cf.fetchImpl;

  await store.loadHandle('tester');
  const { contests } = store.getSnapshot();
  assert.equal(contests.length, 2);
  const pending = contests.find((c) => !c.isEnriched);
  assert.ok(pending, 'expected a row that is still being enriched');

  // Details page lookup works before anything was written to storage.
  const { contest } = await store.findContest(String(pending.contestId), pending.virtualStartTime);
  assert.ok(contest);
  assert.equal(contest.key, pending.key);

  // Coming back to the list (init again) keeps all rows and does not refetch.
  const statusCalls = cf.calls['user.status'];
  await store.init();
  assert.equal(store.getSnapshot().contests.length, 2);
  assert.equal(cf.calls['user.status'], statusCalls);

  await waitFor(() => allEnriched(store));
});

test('Clear Data wipes state and storage', async () => {
  const store = await loadStore();
  const cf = fakeCodeforces();
  globalThis.fetch = cf.fetchImpl;
  await store.loadHandle('tester');
  await waitFor(() => allEnriched(store));

  await store.clearAllData();
  const snap = store.getSnapshot();
  assert.equal(snap.handle, '');
  assert.equal(snap.contests.length, 0);
  assert.equal(globalThis.localStorage.getItem('cf_handle'), null);
});

test('Clear Data during an in-flight enrichment never writes rows back', async () => {
  const store = await loadStore();
  const cf = fakeCodeforces({ standingsDelayMs: 150 });
  globalThis.fetch = cf.fetchImpl;

  await store.loadHandle('tester'); // enrichment now running in the background
  await store.clearAllData();
  await new Promise((r) => setTimeout(r, 2600)); // longer than the 2 s storage flush

  const keys = Array.from({ length: globalThis.localStorage.length }, (_, i) => globalThis.localStorage.key(i));
  assert.deepEqual(keys.filter((k) => k.startsWith('cf_vc_v5:')), []);
  assert.equal(store.getSnapshot().contests.length, 0);
});
