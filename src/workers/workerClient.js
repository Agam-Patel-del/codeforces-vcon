/**
 * Runs heavy tasks (JSON parsing of multi-MB API responses, seed computation)
 * in a dedicated Worker so the page never freezes. Falls back to running the
 * same code on the current thread when Workers are unavailable or fail to
 * start, so behaviour is identical either way.
 */
import { runTask } from './tasks.js';

let worker = null;
let workerDisabled = typeof Worker === 'undefined';
let nextId = 1;
const pending = new Map();

function failAllPending(error) {
  for (const { reject } of pending.values()) reject(error);
  pending.clear();
}

function getWorker() {
  if (workerDisabled) return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./cfWorker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (event) => {
      const { id, ok, result, error } = event.data || {};
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error));
    };
    worker.onerror = (event) => {
      // The worker itself crashed / failed to load: stop using it and let
      // callers retry in-thread.
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      workerDisabled = true;
      try { worker.terminate(); } catch (e) { /* ignore */ }
      worker = null;
      const err = new Error('WORKER_UNAVAILABLE');
      err.workerUnavailable = true;
      failAllPending(err);
    };
  } catch (e) {
    workerDisabled = true;
    worker = null;
  }
  return worker;
}

/**
 * @param {string} op - task name from tasks.js
 * @param {object} payload - structured-cloneable payload
 * @param {Transferable[]} [transfer] - e.g. [arrayBuffer] to move without copying
 */
async function runInWorker(op, payload, transfer = []) {
  const w = getWorker();
  if (!w) return runTask(op, payload);

  try {
    return await new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      w.postMessage({ id, op, payload }, transfer);
    });
  } catch (err) {
    if (err && err.workerUnavailable) {
      // Transferred buffers are detached; only retry if the payload is intact.
      const detached = payload && payload.buffer && payload.buffer.byteLength === 0 && transfer.length > 0;
      if (!detached) return runTask(op, payload);
    }
    throw err;
  }
}

function isWorkerAvailable() {
  return !workerDisabled;
}

export { runInWorker, isWorkerAvailable };
