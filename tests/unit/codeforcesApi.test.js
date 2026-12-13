import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchApi,
  getUserInfo,
  getUserRating,
  getUserStatus,
  getContestList,
  getContestStandings,
  getContestStatus,
  getContestRatingChanges,
  getProblemsetProblems,
  getContestStandingsSummary,
  getUserStatusDigest,
  configureApi,
  CodeforcesApiError
} from '../../src/api/codeforcesApi.js';
import { apiResponse, jsonResponse } from '../helpers/env.js';

configureApi({ minIntervalMs: 0, retryBaseDelayMs: 1 });

function withFetch(fn, impl) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = original;
    });
}

test('fetchApi builds URL, skips null params, and returns result', async () => {
  await withFetch(async () => {
    const calls = [];
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return jsonResponse([{ handle: 'ap2822334', rating: 1477 }]);
    };
    const result = await fetchApi('/user.info', { handles: 'ap2822334', from: null, count: undefined });
    assert.deepEqual(result, [{ handle: 'ap2822334', rating: 1477 }]);
    assert.equal(calls.length, 1);
    const parsed = new URL(calls[0]);
    assert.equal(parsed.origin + parsed.pathname, 'https://codeforces.com/api/user.info');
    assert.equal(parsed.searchParams.get('handles'), 'ap2822334');
    assert.equal(parsed.searchParams.has('from'), false);
    assert.equal(parsed.searchParams.has('count'), false);
  });
});

test('fetchApi deduplicates identical in-flight requests', async () => {
  await withFetch(async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return jsonResponse(['ok']);
    };
    const [a, b] = await Promise.all([
      fetchApi('/user.rating', { handle: 'dedupe-user' }),
      fetchApi('/user.rating', { handle: 'dedupe-user' })
    ]);
    assert.deepEqual(a, ['ok']);
    assert.deepEqual(b, ['ok']);
    assert.equal(calls, 1);
  });
});

test('fetchApi throws CodeforcesApiError for API-level failures', async () => {
  await withFetch(async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return apiResponse({ status: 'FAILED', comment: 'handle not found' });
    };
    await assert.rejects(
      fetchApi('/user.info', { handles: 'no-such-handle-xyz' }),
      (err) => err instanceof CodeforcesApiError && err.status === 'FAILED' && err.comment === 'handle not found'
    );
    assert.equal(calls, 1); // explicit API errors are not retried
  });
});

test('fetchApi retries transient invalid JSON then succeeds', async () => {
  await withFetch(async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      if (calls === 1) return apiResponse('<html>rate limited</html>');
      return jsonResponse(['recovered']);
    };
    const result = await fetchApi('/contest.list', { gym: false, marker: 'retry-test' });
    assert.deepEqual(result, ['recovered']);
    assert.equal(calls, 2);
  });
});

test('API helper functions map to expected endpoints', async () => {
  await withFetch(async () => {
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      return jsonResponse([{ ok: true }]);
    };

    await getUserInfo('ap2822334');
    await getUserRating('ap2822334');
    await getUserStatus('ap2822334', 1, 10);
    await getContestList(true);
    await getContestStandings(123, { from: 1, count: 2 });
    await getContestStatus(123, 'ap2822334');
    await getContestRatingChanges(123);
    await getProblemsetProblems('dp');

    const paths = urls.map((u) => new URL(u).pathname.replace('/api', ''));
    assert.deepEqual(paths, [
      '/user.info',
      '/user.rating',
      '/user.status',
      '/contest.list',
      '/contest.standings',
      '/contest.status',
      '/contest.ratingChanges',
      '/problemset.problems'
    ]);
  });
});

test('"Call limit exceeded" is retried with backoff instead of failing', async () => {
  await withFetch(async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      if (calls < 3) return apiResponse({ status: 'FAILED', comment: 'Call limit exceeded' }, { status: 503, ok: false });
      return jsonResponse(['after-limit']);
    };
    const result = await fetchApi('/user.rating', { handle: 'limit-test' });
    assert.deepEqual(result, ['after-limit']);
    assert.equal(calls, 3);
  });
});

test('persistent failures give up after maxAttempts', async () => {
  await withFetch(async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return apiResponse('<html>cloudflare</html>', { status: 503, ok: false });
    };
    await assert.rejects(fetchApi('/user.rating', { handle: 'always-503' }), /HTTP 503/);
    assert.equal(calls, 4);
  });
});

test('rate limiter spaces consecutive requests', async () => {
  configureApi({ minIntervalMs: 60 });
  try {
    await withFetch(async () => {
      const times = [];
      globalThis.fetch = async () => {
        times.push(Date.now());
        return jsonResponse([]);
      };
      await Promise.all([
        fetchApi('/user.rating', { handle: 'spaced-1' }),
        fetchApi('/user.rating', { handle: 'spaced-2' }),
        fetchApi('/user.rating', { handle: 'spaced-3' })
      ]);
      assert.equal(times.length, 3);
      assert.ok(times[1] - times[0] >= 55, `gap ${times[1] - times[0]}`);
      assert.ok(times[2] - times[1] >= 55, `gap ${times[2] - times[1]}`);
    });
  } finally {
    configureApi({ minIntervalMs: 0 });
  }
});

test('transforms reduce large payloads (standings summary, status digest)', async () => {
  await withFetch(async () => {
    globalThis.fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('contest.standings')) {
        return jsonResponse({
          contest: { id: 5, name: 'R', type: 'CF', phase: 'FINISHED', durationSeconds: 7200, extra: 'dropped' },
          problems: [{ index: 'A', name: 'P', points: 500, tags: ['x'] }],
          rows: [
            { points: 300, penalty: 0, party: { participantType: 'CONTESTANT' }, problemResults: [] },
            { points: 900, penalty: 0, party: { participantType: 'CONTESTANT' }, problemResults: [] },
            { points: 999, penalty: 0, party: { participantType: 'VIRTUAL' }, problemResults: [] }
          ]
        });
      }
      return jsonResponse([
        { id: 3, contestId: 1, verdict: 'OK', problem: { index: 'A' }, author: { participantType: 'PRACTICE', members: [{ handle: 'Real' }] } },
        { id: 2, contestId: 1, verdict: 'TESTING', problem: { index: 'B' }, author: { participantType: 'VIRTUAL', startTimeSeconds: 10, members: [{ handle: 'Real' }] } }
      ]);
    };

    const st = await getContestStandingsSummary(5);
    assert.deepEqual(st.points, [900, 300]); // official rows only, best first
    assert.equal(st.contest.extra, undefined);
    assert.deepEqual(st.problems, [{ index: 'A', name: 'P', points: 500 }]);

    const digest = await getUserStatusDigest('real', 1, 10);
    assert.equal(digest.count, 2);
    assert.equal(digest.maxId, 3);
    assert.equal(digest.nonFinalMinId, 2);
    assert.equal(digest.canonicalHandle, 'Real');
    assert.deepEqual(digest.solvedKeys, ['1_A']);
    assert.equal(digest.participations.length, 1);
  });
});
