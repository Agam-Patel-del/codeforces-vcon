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
  CodeforcesApiError
} from '../../src/api/codeforcesApi.js';
import { apiResponse, jsonResponse } from '../helpers/env.js';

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
