import { detectAuthFromDocument } from '../utils/authDetect.js';

/**
 * Storage layout (schema v5)
 * --------------------------
 * Small global values live under fixed keys (KEYS). Per-handle and
 * per-contest data live under their own prefixed keys (PREFIXES) so a write
 * only re-serializes the item that changed, never a giant map of everything.
 *
 * Handles are case-insensitive on Codeforces, so per-handle keys use the
 * lower-cased handle.
 */
const SCHEMA_VERSION = 5;

const KEYS = {
  SCHEMA_VERSION: 'cf_schema_version',
  HANDLE: 'cf_handle',
  AUTH_HANDLE: 'cf_auth_handle',
  AUTH_CLASS: 'cf_auth_class',
  AUTH_CHECKED_AT: 'cf_auth_checked_at',
  CONTEST_LIST: 'cf_contest_list',
  CONTEST_LIST_FETCHED_AT: 'cf_contest_list_fetched_at',
  GYM_METADATA: 'cf_gym_metadata',
  LAST_SYNC: 'cf_last_sync',
  HANDLE_LRU: 'cf_handle_lru',
  CONTEST_PROBLEM_COUNTS: 'cf_contest_problem_counts',
  CONTEST_PROBLEM_COUNTS_FETCHED_AT: 'cf_contest_problem_counts_fetched_at'
};

const PREFIXES = {
  VIRTUAL_CONTESTS: 'cf_vc_v5:',
  RATING_HISTORY: 'cf_rh_v5:',
  ALL_SOLVED: 'cf_solved_v5:',
  USER_SUBMISSIONS: 'cf_subs_v5:',
  RATING_SUMMARY: 'cf_rs_v5:'
};

const PER_HANDLE_PREFIXES = [
  PREFIXES.VIRTUAL_CONTESTS,
  PREFIXES.RATING_HISTORY,
  PREFIXES.ALL_SOLVED,
  PREFIXES.USER_SUBMISSIONS
];

// Legacy (schema <= 4) keys that held maps of every handle / contest.
const LEGACY = {
  VIRTUAL_CONTESTS: 'cf_virtual_contests_v4',
  RATING_HISTORY: 'cf_rating_history',
  ALL_SOLVED: 'cf_all_solved'
};

const MAX_CACHED_HANDLES = 25;

function handleKey(handle) {
  return String(handle || '').trim().toLowerCase();
}

// ---------------------------------------------------------------------------
// Backend: chrome.storage.local, falling back to localStorage.
// ---------------------------------------------------------------------------
function hasChromeStorage() {
  return typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.local;
}

function lastErrorMessage() {
  try {
    return hasChromeStorage() && chrome.runtime && chrome.runtime.lastError
      ? chrome.runtime.lastError.message
      : null;
  } catch (e) {
    return null;
  }
}

function safeParse(raw) {
  try {
    return JSON.parse(raw);
  } catch (e) {
    return raw;
  }
}

function localStorageBackend() {
  return {
    get: (keys, callback) => {
      const result = {};
      if (keys === null || keys === undefined) {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k !== null) result[k] = safeParse(localStorage.getItem(k));
        }
      } else {
        const list = typeof keys === 'string' ? [keys] : (Array.isArray(keys) ? keys : Object.keys(keys));
        list.forEach(k => {
          const val = localStorage.getItem(k);
          if (val !== null) result[k] = safeParse(val);
          else if (!Array.isArray(keys) && typeof keys === 'object') result[k] = keys[k];
        });
      }
      callback(result);
    },
    set: (items, callback) => {
      Object.entries(items).forEach(([key, value]) => {
        if (value === undefined) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(value));
      });
      if (callback) callback();
    },
    remove: (keys, callback) => {
      (Array.isArray(keys) ? keys : [keys]).forEach(k => localStorage.removeItem(k));
      if (callback) callback();
    },
    clear: (callback) => {
      localStorage.clear();
      if (callback) callback();
    }
  };
}

function getStorage() {
  return hasChromeStorage() ? chrome.storage.local : localStorageBackend();
}

function rawGet(keys) {
  return new Promise(resolve => {
    getStorage().get(keys, result => resolve(result || {}));
  });
}

function rawSet(items) {
  return new Promise(resolve => {
    getStorage().set(items, () => {
      const err = lastErrorMessage();
      if (err) console.warn('[vcon] storage write failed:', err);
      resolve();
    });
  });
}

function rawRemove(keys) {
  return new Promise(resolve => {
    const list = Array.isArray(keys) ? keys : [keys];
    if (list.length === 0) return resolve();
    getStorage().remove(list, () => resolve());
  });
}

async function rawGetAllKeys() {
  const local = getStorage();
  if (typeof local.getKeys === 'function') {
    try {
      const keys = await local.getKeys();
      if (Array.isArray(keys)) return keys;
    } catch (e) { /* fall through */ }
  }
  return Object.keys(await rawGet(null));
}

// ---------------------------------------------------------------------------
// One-time migration from schema <= 4 + purge of obsolete cf_* keys.
// Runs only when the stored schema version is older than SCHEMA_VERSION, so
// normal page loads never read the whole storage area.
// ---------------------------------------------------------------------------
function isKnownKey(key) {
  if (Object.values(KEYS).includes(key)) return true;
  return Object.values(PREFIXES).some(p => key.startsWith(p));
}

async function migrateAndPurge() {
  const versionData = await rawGet([KEYS.SCHEMA_VERSION]);
  if (versionData[KEYS.SCHEMA_VERSION] === SCHEMA_VERSION) return;

  try {
    const legacy = await rawGet([LEGACY.VIRTUAL_CONTESTS, LEGACY.RATING_HISTORY, LEGACY.ALL_SOLVED]);
    const writes = {};
    const moveMap = (map, prefix, pickBetter) => {
      if (!map || typeof map !== 'object' || Array.isArray(map)) return;
      for (const [handle, value] of Object.entries(map)) {
        if (value == null) continue;
        const key = prefix + handleKey(handle);
        writes[key] = writes[key] !== undefined ? pickBetter(writes[key], value) : value;
      }
    };
    const longer = (a, b) => ((Array.isArray(b) ? b.length : 0) > (Array.isArray(a) ? a.length : 0) ? b : a);
    moveMap(legacy[LEGACY.VIRTUAL_CONTESTS], PREFIXES.VIRTUAL_CONTESTS, longer);
    moveMap(legacy[LEGACY.RATING_HISTORY], PREFIXES.RATING_HISTORY, longer);
    moveMap(legacy[LEGACY.ALL_SOLVED], PREFIXES.ALL_SOLVED, longer);
    if (Object.keys(writes).length > 0) await rawSet(writes);

    const lruData = await rawGet([KEYS.HANDLE_LRU]);
    if (Array.isArray(lruData[KEYS.HANDLE_LRU])) {
      const seen = new Set();
      const lru = [];
      for (const h of lruData[KEYS.HANDLE_LRU]) {
        const k = handleKey(h);
        if (k && !seen.has(k)) { seen.add(k); lru.push(k); }
      }
      await rawSet({ [KEYS.HANDLE_LRU]: lru });
    }

    const allKeys = await rawGetAllKeys();
    const obsolete = allKeys.filter(k => k.startsWith('cf_') && !isKnownKey(k));
    await rawRemove(obsolete);
  } catch (e) {
    console.warn('[vcon] storage migration failed; continuing with fresh cache', e);
  }
  await rawSet({ [KEYS.SCHEMA_VERSION]: SCHEMA_VERSION });
}

let readyPromise = null;
function storageReady() {
  if (!readyPromise) {
    readyPromise = migrateAndPurge().catch(() => {});
  }
  return readyPromise;
}
storageReady();

// ---------------------------------------------------------------------------
// Primitive helpers
// ---------------------------------------------------------------------------
async function get(key) {
  await storageReady();
  const result = await rawGet([key]);
  return result[key];
}

async function set(key, value) {
  await storageReady();
  if (value === null || value === undefined) {
    return rawRemove([key]);
  }
  return rawSet({ [key]: value });
}

async function remove(keys) {
  await storageReady();
  return rawRemove(keys);
}

// Serializes read-modify-write cycles per key so concurrent updates never
// overwrite each other.
const keyQueues = new Map();
function updateKey(key, updater) {
  const previous = keyQueues.get(key) || Promise.resolve();
  const next = previous.then(async () => {
    const current = await get(key);
    const updated = await updater(current);
    await set(key, updated);
    return updated;
  });
  const settled = next.catch(() => {});
  keyQueues.set(key, settled);
  settled.then(() => {
    if (keyQueues.get(key) === settled) keyQueues.delete(key);
  });
  return next;
}

// ---------------------------------------------------------------------------
// Handle + LRU
// ---------------------------------------------------------------------------
async function getHandle() {
  return get(KEYS.HANDLE);
}

async function evictHandleData(handle) {
  const hk = handleKey(handle);
  if (!hk) return;
  await remove(PER_HANDLE_PREFIXES.map(p => p + hk));
}

/**
 * Marks a handle as recently used. Call once per handle load (not on every
 * read). Evicts the least-recently-used non-primary handles beyond the cap.
 */
async function touchHandle(handle) {
  const hk = handleKey(handle);
  if (!hk) return;
  const primary = handleKey(await getHandle());
  const evicted = [];
  await updateKey(KEYS.HANDLE_LRU, (current) => {
    let lru = (Array.isArray(current) ? current : []).map(handleKey).filter(h => h && h !== hk);
    lru.unshift(hk);
    while (lru.length > MAX_CACHED_HANDLES) {
      let indexToEvict = -1;
      for (let i = lru.length - 1; i >= 0; i--) {
        if (lru[i] !== primary && lru[i] !== hk) {
          indexToEvict = i;
          break;
        }
      }
      if (indexToEvict === -1) break;
      evicted.push(lru.splice(indexToEvict, 1)[0]);
    }
    return lru;
  });
  for (const h of evicted) {
    await evictHandleData(h);
  }
}

async function setHandle(handle) {
  await set(KEYS.HANDLE, handle || null);
  if (handle) await touchHandle(handle);
}

/** Removes everything cached for one handle (used by Force Refresh). */
async function clearHandleData(handle) {
  await evictHandleData(handle);
}

// ---------------------------------------------------------------------------
// Contest list / gym metadata / problem counts
// ---------------------------------------------------------------------------
async function getCachedContestList() {
  return get(KEYS.CONTEST_LIST);
}

async function getContestListFetchedAt() {
  return (await get(KEYS.CONTEST_LIST_FETCHED_AT)) || 0;
}

async function setCachedContestList(contests) {
  await set(KEYS.CONTEST_LIST, contests);
  await set(KEYS.CONTEST_LIST_FETCHED_AT, Date.now());
}

async function getCachedGymMetadata() {
  return (await get(KEYS.GYM_METADATA)) || {};
}

async function setCachedGymMetadataItem(contestId, metadata) {
  if (!contestId || !metadata) return;
  await updateKey(KEYS.GYM_METADATA, (current) => {
    const map = current && typeof current === 'object' ? current : {};
    map[contestId] = {
      name: metadata.name,
      startTimeSeconds: metadata.startTimeSeconds,
      durationSeconds: metadata.durationSeconds
    };
    return map;
  });
}

async function getCachedContestProblemCounts() {
  return get(KEYS.CONTEST_PROBLEM_COUNTS);
}

async function getProblemCountsFetchedAt() {
  return (await get(KEYS.CONTEST_PROBLEM_COUNTS_FETCHED_AT)) || 0;
}

async function setCachedContestProblemCounts(counts) {
  await set(KEYS.CONTEST_PROBLEM_COUNTS, counts);
  await set(KEYS.CONTEST_PROBLEM_COUNTS_FETCHED_AT, Date.now());
}

// ---------------------------------------------------------------------------
// Per-handle data
// ---------------------------------------------------------------------------
async function getCachedVirtualContests(handle) {
  return get(PREFIXES.VIRTUAL_CONTESTS + handleKey(handle));
}

async function setCachedVirtualContests(handle, data) {
  return set(PREFIXES.VIRTUAL_CONTESTS + handleKey(handle), data);
}

/**
 * Merges contest rows into the cached list for a handle (by `key`), safely
 * serialized against other writers.
 */
async function mergeCachedVirtualContests(handle, rows) {
  if (!rows || rows.length === 0) return;
  await updateKey(PREFIXES.VIRTUAL_CONTESTS + handleKey(handle), (current) => {
    const map = new Map((Array.isArray(current) ? current : []).map(c => [c.key, c]));
    for (const row of rows) map.set(row.key, row);
    return Array.from(map.values());
  });
}

async function getCachedRatingHistory(handle) {
  return get(PREFIXES.RATING_HISTORY + handleKey(handle));
}

async function setCachedRatingHistory(handle, history) {
  return set(PREFIXES.RATING_HISTORY + handleKey(handle), history);
}

async function getCachedAllSolved(handle) {
  return (await get(PREFIXES.ALL_SOLVED + handleKey(handle))) || [];
}

async function setCachedAllSolved(handle, solvedList) {
  return set(PREFIXES.ALL_SOLVED + handleKey(handle), solvedList);
}

/**
 * Incremental user.status sync state:
 * { watermark, participations: [slim submissions], canonicalHandle, fetchedAt }
 */
async function getCachedUserSubmissions(handle) {
  return get(PREFIXES.USER_SUBMISSIONS + handleKey(handle));
}

async function setCachedUserSubmissions(handle, state) {
  return set(PREFIXES.USER_SUBMISSIONS + handleKey(handle), state);
}

// ---------------------------------------------------------------------------
// Per-contest rating summary (immutable once a contest is rated)
// ---------------------------------------------------------------------------
async function getCachedRatingSummary(contestId) {
  return get(PREFIXES.RATING_SUMMARY + contestId);
}

async function setCachedRatingSummary(contestId, summary) {
  return set(PREFIXES.RATING_SUMMARY + contestId, summary);
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------
async function getLastSyncTime() {
  return get(KEYS.LAST_SYNC);
}

async function setLastSyncTime(timestamp = Date.now()) {
  return set(KEYS.LAST_SYNC, timestamp);
}

async function clearCache() {
  await storageReady();
  await new Promise(resolve => {
    getStorage().clear(() => resolve());
  });
  // Keep the schema marker so the next load doesn't re-run the migration scan.
  await rawSet({ [KEYS.SCHEMA_VERSION]: SCHEMA_VERSION });
}

async function getAuthHandle() {
  return (await get(KEYS.AUTH_HANDLE)) || null;
}

async function setAuthHandle(handle) {
  return set(KEYS.AUTH_HANDLE, handle || null);
}

async function getAuthClass() {
  return (await get(KEYS.AUTH_CLASS)) || null;
}

async function setAuthClass(cls) {
  return set(KEYS.AUTH_CLASS, cls || null);
}

// The extension page re-checks login state with Codeforces at most this
// often; the content script keeps it fresh while the user browses CF.
const AUTH_RECHECK_MS = 5 * 60 * 1000;
let authSyncInFlight = null;

async function performAuthSync() {
  if (typeof fetch === 'undefined' || typeof DOMParser === 'undefined') return null;
  if (typeof navigator !== 'undefined' && navigator && navigator.onLine === false) return null;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = setTimeout(() => controller && controller.abort(), 8000);
  try {
    const response = await fetch('https://codeforces.com/', {
      credentials: 'include',
      cache: 'no-cache',
      signal: controller ? controller.signal : undefined
    });
    if (!response.ok) return null;
    const html = await response.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const auth = detectAuthFromDocument(doc);
    if (!auth) return null;
    await setAuthHandle(auth.handle);
    await setAuthClass(auth.userClass);
    return auth;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Re-checks the logged-in Codeforces user by loading the CF home page.
 * Throttled (AUTH_RECHECK_MS) and de-duplicated; pass { force: true } to bypass.
 */
async function syncAuthFromCodeforces({ force = false } = {}) {
  try {
    if (!force) {
      const lastChecked = (await get(KEYS.AUTH_CHECKED_AT)) || 0;
      if (Date.now() - lastChecked < AUTH_RECHECK_MS) return null;
    }
    if (authSyncInFlight) return authSyncInFlight;
    await set(KEYS.AUTH_CHECKED_AT, Date.now());
    authSyncInFlight = performAuthSync().catch(() => null).finally(() => {
      authSyncInFlight = null;
    });
    return authSyncInFlight;
  } catch (e) {
    return null;
  }
}

export {
  KEYS,
  PREFIXES,
  SCHEMA_VERSION,
  MAX_CACHED_HANDLES,
  handleKey,
  storageReady,
  getHandle,
  setHandle,
  touchHandle,
  clearHandleData,
  getAuthHandle,
  setAuthHandle,
  getAuthClass,
  setAuthClass,
  syncAuthFromCodeforces,
  getCachedContestList,
  getContestListFetchedAt,
  setCachedContestList,
  getCachedGymMetadata,
  setCachedGymMetadataItem,
  getCachedVirtualContests,
  setCachedVirtualContests,
  mergeCachedVirtualContests,
  getCachedRatingHistory,
  setCachedRatingHistory,
  getCachedRatingSummary,
  setCachedRatingSummary,
  getCachedContestProblemCounts,
  getProblemCountsFetchedAt,
  setCachedContestProblemCounts,
  getCachedAllSolved,
  setCachedAllSolved,
  getCachedUserSubmissions,
  setCachedUserSubmissions,
  getLastSyncTime,
  setLastSyncTime,
  clearCache
};
