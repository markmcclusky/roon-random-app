/**
 * Concurrency helpers for the Roon Browse API
 *
 * Roon's browse hierarchy is a single stateful cursor per extension session:
 * every workflow does pop_all → navigate → load. If two workflows overlap
 * (two browsers, or a click during startup), they move each other's cursor
 * and load the wrong lists. createBrowseLock serializes whole workflows.
 */

import { AsyncLocalStorage } from 'async_hooks';

/**
 * Creates a reentrant async lock.
 *
 * Calls run one at a time in arrival order. A call made from inside a locked
 * workflow (e.g. switchProfile → listProfiles) runs immediately instead of
 * queueing behind itself, so nested workflows cannot deadlock.
 *
 * @returns {Function} withLock(fn) → Promise of fn's result
 */
export function createBrowseLock() {
  const context = new AsyncLocalStorage();
  let tail = Promise.resolve();

  return function withLock(fn) {
    if (context.getStore()) {
      return Promise.resolve().then(fn);
    }

    const run = tail.then(() => context.run(true, fn));
    // The next caller waits for this one to settle, whether it succeeds or not
    tail = run.catch(() => {});
    return run;
  };
}

/**
 * Rejects if a promise does not settle within the given time.
 * @param {Promise} promise - Operation to wait for
 * @param {number} ms - Timeout in milliseconds
 * @param {string} label - Name used in the timeout error
 * @returns {Promise}
 */
export function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms / 1000}s`)),
      ms
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
