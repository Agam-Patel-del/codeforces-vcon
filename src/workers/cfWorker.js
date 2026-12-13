import { runTask } from './tasks.js';

self.onmessage = (event) => {
  const { id, op, payload } = event.data || {};
  try {
    const result = runTask(op, payload);
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: (err && err.message) || String(err) });
  }
};
