/**
 * Session-wide store for the loaded handle's contests + the progressive
 * enrichment scheduler.
 *
 * It lives outside React so the data (including rows that are not enriched
 * yet) survives navigation between the list and the details page, and
 * enrichment keeps running in the background regardless of which page is
 * shown. Components subscribe via useSyncExternalStore.
 */
import {
  loadFromCache,
  loadOrDiscoverContests,
  enrichSingleContest,
  isPendingEnrichment,
  flushStorageUpdates,
  resetServiceMemory
} from './virtualContestService.js';
import {
  getHandle,
  setHandle as saveHandleToStorage,
  clearHandleData,
  clearCache,
  getCachedVirtualContests,
  handleKey
} from './storageService.js';

// The Codeforces API allows ~1 call / 2 s, and every contest needs up to two
// calls, so more concurrency would only queue. Two workers keep one request
// in flight while the previous result is being processed.
const CONCURRENCY_LIMIT = 2;
const UI_BATCH_MS = 400;

let state = {
  handle: '',
  contests: [],
  loading: false,
  error: null,
  warning: null,
  lastSync: null,
  initialized: false,
  syncing: false
};

const listeners = new Set();

function emit() {
  for (const fn of listeners) fn();
}

function setState(patch) {
  state = { ...state, ...patch };
  emit();
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function getSnapshot() {
  return state;
}

// ---------------------------------------------------------------------------
// Enrichment scheduler
// ---------------------------------------------------------------------------
let generation = 0; // bumped on handle change / refresh / clear
let contestMap = new Map();
let attempted = new Set(); // keys tried in the current generation
let priorityKeys = []; // keys visible on screen (or opened in details)
let activeWorkers = 0;
let pendingUpdates = [];
let updateTimer = null;

function applyPendingUpdates() {
  if (updateTimer) {
    clearTimeout(updateTimer);
    updateTimer = null;
  }
  if (pendingUpdates.length === 0) return;
  const batch = pendingUpdates;
  pendingUpdates = [];
  const byKey = new Map(batch.map(c => [c.key, c]));
  setState({
    contests: state.contests.map(c => byKey.get(c.key) || c)
  });
}

function queueUpdate(row) {
  pendingUpdates.push(row);
  if (!updateTimer) {
    updateTimer = setTimeout(applyPendingUpdates, UI_BATCH_MS);
  }
}

function pickNext() {
  const byKey = new Map(state.contests.map(c => [c.key, c]));
  for (const key of priorityKeys) {
    const c = byKey.get(key);
    if (c && isPendingEnrichment(c) && !attempted.has(key)) return c;
  }
  for (const c of state.contests) {
    if (isPendingEnrichment(c) && !attempted.has(c.key)) return c;
  }
  return null;
}

async function worker(myGeneration) {
  activeWorkers++;
  try {
    while (myGeneration === generation) {
      const next = pickNext();
      if (!next) break;
      attempted.add(next.key);
      try {
        const enriched = await enrichSingleContest(state.handle, next, contestMap);
        if (myGeneration !== generation) break;
        if (enriched) queueUpdate(enriched);
      } catch (e) {
        if (myGeneration !== generation) break;
        console.warn(`Failed to enrich contest ${next.contestId}:`, e);
        queueUpdate({ ...next, isEnriched: next.isEnriched, needsRefresh: false, enrichError: true });
      }
    }
  } finally {
    activeWorkers--;
    if (activeWorkers === 0 && myGeneration === generation) {
      applyPendingUpdates();
      setState({ syncing: false });
    }
  }
}

function pump() {
  if (!state.handle) return;
  const myGeneration = generation;
  let started = false;
  while (activeWorkers < CONCURRENCY_LIMIT && pickNextAvailable(activeWorkers)) {
    started = true;
    worker(myGeneration);
  }
  if (started && !state.syncing) setState({ syncing: true });
}

// Ensures we don't start more workers than there are remaining items.
function pickNextAvailable(alreadyRunning) {
  let remaining = 0;
  for (const c of state.contests) {
    if (isPendingEnrichment(c) && !attempted.has(c.key)) {
      remaining++;
      if (remaining > alreadyRunning) return true;
    }
  }
  return false;
}

function resetScheduler() {
  generation++;
  attempted = new Set();
  pendingUpdates = [];
  if (updateTimer) {
    clearTimeout(updateTimer);
    updateTimer = null;
  }
}

/** Visible rows are enriched first. */
function setPriorityKeys(keys) {
  priorityKeys = Array.isArray(keys) ? keys : [];
  pump();
}

/** Puts one row at the very front of the queue (details page). */
function prioritize(key) {
  priorityKeys = [key, ...priorityKeys.filter(k => k !== key)];
  pump();
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------
async function refreshFromNetwork(handle, { full = false } = {}) {
  const myGeneration = generation;
  const hasExistingData = state.contests.length > 0;
  setState({
    loading: !hasExistingData,
    error: null,
    warning: null,
    syncing: true
  });

  try {
    const result = await loadOrDiscoverContests(handle, { full });
    if (myGeneration !== generation) return;
    contestMap = result.contestMap || new Map();

    // If Codeforces reports different capitalisation, show the real handle.
    let displayHandle = handle;
    if (result.canonicalHandle && handleKey(result.canonicalHandle) === handleKey(handle) && result.canonicalHandle !== handle) {
      displayHandle = result.canonicalHandle;
      saveHandleToStorage(displayHandle).catch(() => {});
    }

    setState({
      handle: displayHandle,
      contests: result.contests || [],
      lastSync: result.lastSync || Date.now(),
      loading: false,
      syncing: false
    });
    pump();
  } catch (err) {
    if (myGeneration !== generation) return;
    const message = (err && err.message) || 'An unknown error occurred';
    if (state.contests.length > 0) {
      setState({ loading: false, syncing: false, warning: message });
      pump();
      return;
    }
    // Fall back to whatever is cached.
    try {
      const cached = await loadFromCache(handle);
      if (myGeneration !== generation) return;
      if (cached && cached.contests.length > 0) {
        contestMap = cached.contestMap || new Map();
        setState({
          contests: cached.contests,
          lastSync: cached.lastSync,
          loading: false,
          syncing: false,
          warning: message
        });
        return;
      }
    } catch (e) { /* ignore */ }
    setState({ loading: false, syncing: false, error: message });
  }
}

async function showCached(handle) {
  try {
    const cached = await loadFromCache(handle);
    if (cached && cached.contests.length > 0) {
      contestMap = cached.contestMap || new Map();
      setState({ contests: cached.contests, lastSync: cached.lastSync });
    }
  } catch (e) { /* network refresh will follow */ }
}

/**
 * Called when the list page mounts. Loads the stored handle once per
 * session; navigating back from the details page reuses the in-memory state.
 */
async function init() {
  if (state.initialized) {
    pump();
    return;
  }
  setState({ initialized: true });
  const storedHandle = await getHandle();
  if (!storedHandle || state.handle) return;
  resetScheduler();
  setState({ handle: storedHandle });
  await showCached(storedHandle);
  await refreshFromNetwork(storedHandle);
}

/** Load a (possibly different) handle entered by the user. */
async function loadHandle(newHandle) {
  const handle = String(newHandle || '').trim();
  if (!handle) return;
  await flushStorageUpdates();
  resetScheduler();
  contestMap = new Map();
  setState({ initialized: true, handle, contests: [], error: null, warning: null, lastSync: null });
  await saveHandleToStorage(handle);
  await showCached(handle);
  await refreshFromNetwork(handle);
}

/** Re-sync without dropping the cache (e.g. "Retry" after a warning). */
async function retry() {
  if (!state.handle) return;
  attempted = new Set();
  await refreshFromNetwork(state.handle);
}

/** Deletes this handle's cached data and rebuilds everything from scratch. */
async function forceRefresh() {
  const handle = state.handle;
  if (!handle) return;
  resetScheduler();
  resetServiceMemory(handle);
  await flushStorageUpdates();
  await clearHandleData(handle);
  setState({ contests: [], warning: null, error: null });
  await refreshFromNetwork(handle, { full: true });
}

/** Deletes all extension data. */
async function clearAllData() {
  resetScheduler();
  resetServiceMemory(null);
  await flushStorageUpdates();
  await clearCache();
  contestMap = new Map();
  setState({ handle: '', contests: [], lastSync: null, error: null, warning: null, loading: false, syncing: false });
}

/**
 * Finds a contest row for the details page: in-memory first (includes rows
 * not yet persisted), then storage.
 */
async function findContest(contestId, virtualStartTime) {
  const matches = c => String(c.contestId) === String(contestId) && c.virtualStartTime === virtualStartTime;
  const inMemory = state.contests.find(matches);
  if (inMemory) return { contest: inMemory, handle: state.handle };

  const handle = state.handle || await getHandle();
  if (!handle) return { contest: null, handle: '' };
  const cached = await getCachedVirtualContests(handle);
  const found = Array.isArray(cached) ? cached.find(matches) : null;
  return { contest: found || null, handle };
}

// Persist queued rows when the page is closed or hidden.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', () => { flushStorageUpdates(); });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushStorageUpdates();
    });
  }
}

export {
  subscribe,
  getSnapshot,
  init,
  loadHandle,
  retry,
  forceRefresh,
  clearAllData,
  setPriorityKeys,
  prioritize,
  findContest
};
