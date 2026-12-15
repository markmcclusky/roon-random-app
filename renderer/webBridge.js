/**
 * Web bridge - provides window.roon in a regular browser
 *
 * In Electron, preload.cjs defines window.roon over IPC and this module does
 * nothing. In a browser, it defines the same API over HTTP (requests) and a
 * WebSocket (events), talking to server/app.js.
 *
 * Keep METHODS in sync with preload.cjs (test/webBridge.test.js enforces it).
 */

export const METHODS = {
  getState: 'roon:getState',
  listZones: 'roon:listZones',
  selectZone: 'roon:selectZone',
  getFilters: 'roon:getFilters',
  setFilters: 'roon:setFilters',
  getConnectionSettings: 'roon:getConnectionSettings',
  setConnectionSettings: 'roon:setConnectionSettings',
  testConnection: 'roon:testConnection',
  reconnect: 'roon:reconnect',
  listGenres: 'roon:listGenres',
  getSubgenres: 'roon:getSubgenres',
  playRandomAlbum: 'roon:playRandomAlbum',
  playAlbumByName: 'roon:playAlbumByName',
  playRandomAlbumByArtist: 'roon:playRandomAlbumByArtist',
  getImage: 'roon:getImage',
  getZoneNowPlaying: 'roon:getZoneNowPlaying',
  refreshNowPlaying: 'roon:refreshNowPlaying',
  transportControl: 'roon:transport:control',
  seek: 'roon:seek',
  changeVolume: 'roon:changeVolume',
  muteToggle: 'roon:muteToggle',
  listProfiles: 'roon:listProfiles',
  switchProfile: 'roon:switchProfile',
  getCurrentProfile: 'roon:getCurrentProfile',
  getActivity: 'roon:getActivity',
  addActivity: 'roon:addActivity',
  clearActivity: 'roon:clearActivity',
  removeActivity: 'roon:removeActivity',
};

const INVOKE_URL = '/api/invoke';
const ZONE_STORAGE_KEY = 'roonRandomAlbum.zoneId';
const EVENTS_PATH = '/api/events';
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 10000;

/**
 * Drops trailing undefined arguments. JSON turns undefined array entries into
 * null, and handlers treat an omitted optional argument differently from null.
 * @param {Array} args
 * @returns {Array}
 */
export function trimTrailingUndefined(args) {
  const trimmed = [...args];
  while (trimmed.length && trimmed[trimmed.length - 1] === undefined) {
    trimmed.pop();
  }
  return trimmed;
}

/**
 * Creates a browser implementation of the window.roon API
 * @param {Object} env - Injected browser globals (for testing)
 * @param {Function} env.fetch
 * @param {Function} env.WebSocket
 * @param {Object} env.location - window.location
 * @param {Object} [env.storage] - window.localStorage (remembers this device's zone)
 * @returns {Object} window.roon-compatible API
 */
export function createWebRoonApi({ fetch, WebSocket, location, storage }) {
  // Each browser controls its own zone. It is remembered in localStorage and
  // sent with every request; the server falls back to the last zone selected
  // anywhere when this device hasn't chosen one.
  function readZoneId() {
    try {
      return storage?.getItem(ZONE_STORAGE_KEY) || null;
    } catch {
      return null; // storage blocked (e.g. some private browsing modes)
    }
  }

  function saveZoneId(zoneId) {
    try {
      storage?.setItem(ZONE_STORAGE_KEY, zoneId);
    } catch {
      // Not persisted; the server default still applies
    }
  }

  async function invoke(channel, ...args) {
    const response = await fetch(INVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel,
        args: trimTrailingUndefined(args),
        zoneId: readZoneId(),
      }),
    });

    let body = null;
    try {
      body = await response.json();
    } catch {
      // Non-JSON response (e.g. proxy error page)
    }

    if (!response.ok) {
      throw new Error(body?.error || `Request failed (${response.status})`);
    }
    return body?.result;
  }

  // ---- Events: one shared WebSocket, opened on first subscription ----
  const listeners = new Set();
  let eventsStarted = false;
  let reconnectDelay = RECONNECT_MIN_MS;

  function dispatch(payload) {
    for (const listener of [...listeners]) {
      try {
        listener(payload);
      } catch (error) {
        console.error('[webBridge] Event listener failed:', error);
      }
    }
  }

  function connectEvents() {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${protocol}//${location.host}${EVENTS_PATH}`);

    socket.onopen = () => {
      reconnectDelay = RECONNECT_MIN_MS;
    };

    socket.onmessage = message => {
      let payload;
      try {
        payload = JSON.parse(message.data);
      } catch {
        console.warn('[webBridge] Ignoring malformed event');
        return;
      }
      dispatch(payload);
    };

    socket.onclose = () => {
      // Lost the server, so treat the Core as unreachable until the
      // reconnect snapshot says otherwise
      dispatch({ type: 'core', status: 'disconnected' });
      setTimeout(connectEvents, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
    };
  }

  const api = {};
  for (const [method, channel] of Object.entries(METHODS)) {
    api[method] = (...args) => invoke(channel, ...args);
  }

  // Remember the zone locally first, so the call itself (which emits now
  // playing for the new zone) and every later call use this device's zone
  api.selectZone = async zoneId => {
    if (typeof zoneId === 'string' && zoneId) saveZoneId(zoneId);
    return invoke(METHODS.selectZone, zoneId);
  };

  // Album art is served as cacheable image URLs rather than data URLs.
  // The renderer only uses the result as an <img src> / CSS url().
  api.getImage = async (imageKey, options = {}) => {
    if (!imageKey) return null;
    const params = new URLSearchParams();
    for (const name of ['width', 'height', 'scale', 'format']) {
      if (options?.[name] !== undefined) params.set(name, options[name]);
    }
    const query = params.toString();
    return `/api/image/${encodeURIComponent(imageKey)}${query ? `?${query}` : ''}`;
  };

  api.onEvent = callback => {
    if (typeof callback !== 'function') return () => {};
    listeners.add(callback);
    if (!eventsStarted) {
      eventsStarted = true;
      connectEvents();
    }
    return () => {
      listeners.delete(callback);
    };
  };

  return api;
}

// Install only in a plain browser; Electron's preload already provides window.roon
if (typeof window !== 'undefined' && !window.roon) {
  window.roon = createWebRoonApi({
    fetch: window.fetch.bind(window),
    WebSocket: window.WebSocket,
    location: window.location,
    storage: window.localStorage,
  });
}
