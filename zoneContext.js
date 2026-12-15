/**
 * Per-request zone context
 *
 * In the web app every browser has its own selected zone, sent with each
 * request. runWithZone makes that zone visible to everything the request
 * does — handlers, roonService, and async work they start — without passing
 * it through every function signature.
 *
 * Outside a request context (the Electron app, Roon callbacks), there is no
 * request zone and callers fall back to the saved lastZoneId.
 */

import { AsyncLocalStorage } from 'async_hooks';

const zoneStorage = new AsyncLocalStorage();

/**
 * Runs fn with zoneId as the request's selected zone
 * @param {string|null|undefined} zoneId - Zone for this request (falsy = none)
 * @param {Function} fn - Work to run
 * @returns {*} fn's return value
 */
export function runWithZone(zoneId, fn) {
  return zoneStorage.run({ zoneId: zoneId || null }, fn);
}

/**
 * Returns the zone of the current request, or null outside a request
 * @returns {string|null}
 */
export function getRequestZoneId() {
  return zoneStorage.getStore()?.zoneId ?? null;
}
