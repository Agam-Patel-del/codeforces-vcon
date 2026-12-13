import { runInWorker, isWorkerAvailable } from '../workers/workerClient.js';
import { parseApi } from '../workers/tasks.js';

const BASE_URL = 'https://codeforces.com/api';

class CodeforcesApiError extends Error {
  constructor(status, comment) {
    super(comment);
    this.name = 'CodeforcesApiError';
    this.status = status;
    this.comment = comment;
  }
}

// Codeforces documents its API limit as "at most 1 time per two seconds"
// per client; exceeding it returns FAILED / "Call limit exceeded".
// We keep a small safety margin on top of the documented 2000 ms.
const timing = {
  minIntervalMs: 2100,
  retryBaseDelayMs: 2500,
  requestTimeoutMs: 60000,
  maxAttempts: 4
};

/**
 * Override timings (used by tests). Production code should not call this.
 */
function configureApi(overrides = {}) {
  Object.assign(timing, overrides);
}

// Request deduplication: identical in-flight requests share one promise.
const inFlightRequests = new Map();

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isOffline() {
  return typeof navigator !== 'undefined' && navigator && navigator.onLine === false;
}

// ---------------------------------------------------------------------------
// Rate limiter. Calls are spaced by timing.minIntervalMs. When Web Locks and
// localStorage are available (extension pages), the last-call timestamp is
// shared between every open extension tab so several tabs together still
// respect the Codeforces limit.
// ---------------------------------------------------------------------------
const LAST_CALL_KEY = 'vcon_api_last_call_ms';
let lastRequestTime = 0;
let tokenQueue = Promise.resolve();

function readSharedLastCall() {
  try {
    const v = Number(localStorage.getItem(LAST_CALL_KEY));
    return Number.isFinite(v) ? v : 0;
  } catch (e) {
    return 0;
  }
}

function writeSharedLastCall(ms) {
  try {
    localStorage.setItem(LAST_CALL_KEY, String(ms));
  } catch (e) { /* ignore */ }
}

function canShareAcrossTabs() {
  return typeof navigator !== 'undefined' && navigator && navigator.locks &&
    typeof navigator.locks.request === 'function' &&
    typeof localStorage !== 'undefined' && localStorage !== null;
}

async function waitForSlot(getLast, setLast) {
  const now = Date.now();
  const last = getLast();
  // Guard against clock jumps / bogus stored values far in the future.
  const effectiveLast = last > now + timing.minIntervalMs ? now : last;
  const timeToWait = Math.max(0, effectiveLast + timing.minIntervalMs - now);
  if (timeToWait > 0) await delay(timeToWait);
  setLast(Date.now());
}

function acquireToken() {
  const p = tokenQueue.then(async () => {
    if (timing.minIntervalMs <= 0) {
      lastRequestTime = Date.now();
      return;
    }
    if (canShareAcrossTabs()) {
      await navigator.locks.request('vcon-codeforces-api', () => waitForSlot(
        () => Math.max(lastRequestTime, readSharedLastCall()),
        (ms) => { lastRequestTime = ms; writeSharedLastCall(ms); }
      ));
    } else {
      await waitForSlot(() => lastRequestTime, (ms) => { lastRequestTime = ms; });
    }
  });
  tokenQueue = p.catch(() => {});
  return p;
}

function isCallLimitComment(comment) {
  return typeof comment === 'string' && /call limit exceeded/i.test(comment);
}

function retryDelay(attempt) {
  return timing.retryBaseDelayMs * Math.pow(2, attempt - 1);
}

class RetryableError extends Error {}

/**
 * Parse a response body. Large bodies are handed to the worker as a
 * transferable ArrayBuffer so JSON.parse + reduction happen off the UI thread.
 */
async function parseResponse(response, transform) {
  if (transform && isWorkerAvailable() && typeof response.arrayBuffer === 'function') {
    const buffer = await response.arrayBuffer();
    return runInWorker('parseApi', { buffer, transform }, [buffer]);
  }
  const text = await response.text();
  return parseApi({ text, transform });
}

async function executeRequest(urlString, transform) {
  const maxAttempts = Math.max(1, timing.maxAttempts);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (isOffline()) {
      throw new Error('No internet connection. Please check your network.');
    }

    await acquireToken();

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      if (controller) controller.abort();
    }, timing.requestTimeoutMs);

    try {
      const response = await fetch(urlString, controller ? { signal: controller.signal } : {});
      // The timeout also covers reading/parsing the (possibly large) body.
      const parsed = await parseResponse(response, transform);
      clearTimeout(timeoutId);

      if (parsed.status === 'OK') return parsed.result;

      if (parsed.status === 'INVALID_JSON') {
        // Cloudflare/HTML error pages, truncated bodies, overload pages.
        throw new RetryableError(
          response.ok ? 'Invalid JSON response from Codeforces API' : `Codeforces API returned HTTP ${response.status}`
        );
      }

      if (isCallLimitComment(parsed.comment)) {
        throw new RetryableError('Codeforces API call limit exceeded');
      }

      throw new CodeforcesApiError(parsed.status, parsed.comment);
    } catch (err) {
      clearTimeout(timeoutId);

      if (timedOut || (err && err.name === 'AbortError')) {
        throw new Error(`Request timed out after ${Math.round(timing.requestTimeoutMs / 1000)}s. Please check your internet connection.`);
      }
      // Explicit API errors (e.g. handle not found) are final.
      if (err instanceof CodeforcesApiError) throw err;
      if (isOffline()) {
        throw new Error('No internet connection. Please check your network.');
      }
      if (attempt === maxAttempts) {
        throw err instanceof RetryableError ? new Error(err.message) : err;
      }
      // Transient: network failure, HTTP 5xx/429 pages, call limit, bad JSON.
      await delay(retryDelay(attempt));
    }
  }
  throw new Error('Codeforces API request failed');
}

/**
 * @param {string} endpoint - e.g. '/user.status'
 * @param {object} params - query params (null/undefined skipped)
 * @param {{transform?: string}} [options] - named reducer from api/transforms.js
 */
async function fetchApi(endpoint, params = {}, { transform } = {}) {
  if (isOffline()) {
    throw new Error('No internet connection. Please check your network.');
  }

  const url = new URL(`${BASE_URL}${endpoint}`);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      url.searchParams.append(key, value);
    }
  });
  const urlString = url.toString();
  const dedupeKey = transform ? `${urlString}#${transform}` : urlString;

  if (inFlightRequests.has(dedupeKey)) {
    return inFlightRequests.get(dedupeKey);
  }

  const requestPromise = executeRequest(urlString, transform).finally(() => {
    inFlightRequests.delete(dedupeKey);
  });
  inFlightRequests.set(dedupeKey, requestPromise);
  return requestPromise;
}

async function getUserInfo(handle) {
  const result = await fetchApi('/user.info', { handles: handle });
  return result[0];
}

async function getUserRating(handle) {
  return fetchApi('/user.rating', { handle });
}

async function getUserStatus(handle, from, count) {
  return fetchApi('/user.status', { handle, from, count });
}

/** user.status reduced to a discovery digest (see transforms.statusDigest). */
async function getUserStatusDigest(handle, from, count) {
  return fetchApi('/user.status', { handle, from, count }, { transform: 'statusDigest' });
}

async function getContestList(gym = false) {
  return fetchApi('/contest.list', { gym });
}

async function getContestListSlim(gym = false) {
  return fetchApi('/contest.list', { gym }, { transform: 'contestListSlim' });
}

async function getContestStandings(contestId, { handles, showUnofficial, from, count } = {}) {
  return fetchApi('/contest.standings', { contestId, handles, showUnofficial, from, count });
}

/** Official standings reduced to (points, penalty) pairs + problems. */
async function getContestStandingsSummary(contestId) {
  return fetchApi('/contest.standings', { contestId }, { transform: 'standingsSummary' });
}

async function getContestStatus(contestId, handle) {
  return fetchApi('/contest.status', { contestId, handle });
}

async function getContestRatingChanges(contestId) {
  return fetchApi('/contest.ratingChanges', { contestId });
}

/** Rating changes reduced to a rating histogram + contest adjustments. */
async function getContestRatingSummary(contestId) {
  return fetchApi('/contest.ratingChanges', { contestId }, { transform: 'ratingSummary' });
}

async function getProblemsetProblems(tags = '') {
  return fetchApi('/problemset.problems', tags ? { tags } : {});
}

async function getProblemCounts() {
  return fetchApi('/problemset.problems', {}, { transform: 'problemCounts' });
}

export {
  CodeforcesApiError,
  configureApi,
  fetchApi,
  getUserInfo,
  getUserRating,
  getUserStatus,
  getUserStatusDigest,
  getContestList,
  getContestListSlim,
  getContestStandings,
  getContestStandingsSummary,
  getContestStatus,
  getContestRatingChanges,
  getContestRatingSummary,
  getProblemsetProblems,
  getProblemCounts
};
