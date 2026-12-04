import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function makeMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
    clear() {
      data.clear();
    },
    key(index) {
      return Array.from(data.keys())[index] ?? null;
    },
    get length() {
      return data.size;
    },
    _dump() {
      return Object.fromEntries(data);
    }
  };
}

function installLocalStorage(initial = {}) {
  const storage = makeMemoryStorage(initial);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: storage
  });
  delete globalThis.chrome;
  return storage;
}

function makeChromeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  const local = {
    get(keys, callback) {
      let result;
      if (keys === null || keys === undefined) {
        result = Object.fromEntries(data);
      } else if (typeof keys === 'string') {
        result = data.has(keys) ? { [keys]: data.get(keys) } : {};
      } else if (Array.isArray(keys)) {
        result = {};
        for (const key of keys) if (data.has(key)) result[key] = data.get(key);
      } else {
        result = {};
        for (const key of Object.keys(keys)) {
          result[key] = data.has(key) ? data.get(key) : keys[key];
        }
      }
      callback(result);
    },
    set(items, callback) {
      for (const [key, value] of Object.entries(items)) data.set(key, value);
      if (callback) callback();
    },
    remove(keys, callback) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) data.delete(key);
      if (callback) callback();
    },
    clear(callback) {
      data.clear();
      if (callback) callback();
    },
    _dump() {
      return Object.fromEntries(data);
    }
  };
  return { local, _dump: () => Object.fromEntries(data) };
}

function installChrome(initial = {}) {
  const storage = makeChromeStorage(initial);
  const listeners = [];
  const sentMessages = [];
  const chromeMock = {
    storage,
    runtime: {
      getURL(path) {
        return `chrome-extension://test/${path}`;
      },
      sendMessage(message) {
        sentMessages.push(message);
        return Promise.resolve();
      },
      onMessage: {
        addListener(listener) {
          listeners.push(listener);
        }
      },
      onInstalled: {
        addListener() {}
      }
    }
  };
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: chromeMock
  });
  delete globalThis.localStorage;
  return { chrome: chromeMock, listeners, sentMessages };
}

function jsonResponse(result, { status = 200, ok = true } = {}) {
  return {
    ok,
    status,
    text: async () => JSON.stringify({ status: ok && status >= 200 && status < 300 ? 'OK' : 'FAILED', result })
  };
}

function apiResponse(body, { status = 200, ok = true } = {}) {
  return {
    ok,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
  };
}

function routeFetch(routes) {
  return async (url, options = {}) => {
    const href = typeof url === 'string' ? url : url.toString();
    for (const route of routes) {
      const matched = typeof route.match === 'function' ? route.match(href, options) : false;
      if (matched) {
        if (route.respond) return route.respond(href, options, matched);
        if (route.response) {
          return typeof route.response === 'function' ? route.response(href, options, matched) : route.response;
        }
        return typeof matched === 'object' && ('text' in matched || 'json' in matched) ? matched : matched;
      }
    }
    throw new Error(`Unexpected fetch: ${href}`);
  };
}

async function freshImport(relativePath, suffix = '') {
  const absolute = path.resolve(ROOT, relativePath);
  return import(`${pathToFileURL(absolute).href}?test=${Date.now()}-${Math.random()}${suffix}`);
}

function setOnline(value) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: { onLine: value }
  });
}

function installWindow(overrides = {}) {
  const win = {
    location: { hash: '', href: 'chrome-extension://test/virtual-contests.html' },
    addEventListener() {},
    removeEventListener() {},
    confirm() { return false; },
    ...overrides
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: win });
  return win;
}

function createApiFetch(routes) {
  return routeFetch(routes.map(({ endpoint, result, status = 200, ok = true }) => ({
    match(url) {
      const parsed = new URL(String(url));
      return parsed.pathname === `/api/${endpoint}`;
    },
    response: jsonResponse(result, { status, ok })
  })));
}

export {
  ROOT,
  makeMemoryStorage,
  installLocalStorage,
  makeChromeStorage,
  installChrome,
  installWindow,
  jsonResponse,
  apiResponse,
  routeFetch,
  createApiFetch,
  freshImport,
  setOnline
};
