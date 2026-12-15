/**
 * Request Handlers - transport-neutral bridge between UI and Roon service
 *
 * Each entry maps a channel name (e.g. 'roon:getState') to an async function
 * that validates its arguments and calls into the Roon service. The table has
 * no Electron or HTTP dependency, so the same handlers back both:
 *   - the Electron app (ipcHandlers.js registers them with ipcMain)
 *   - the web server (server/ exposes them over HTTP)
 */

import * as RoonService from './roonService.js';
import {
  Validators,
  VALID_TRANSPORT_ACTIONS,
  MIN_VOLUME,
  MAX_VOLUME,
} from './validators.js';
import { ActivityService } from './services/ActivityService.js';

// ==================== CONSTANTS ====================

export const CHANNELS = {
  // State and configuration
  GET_STATE: 'roon:getState',
  SELECT_ZONE: 'roon:selectZone',
  GET_FILTERS: 'roon:getFilters',
  SET_FILTERS: 'roon:setFilters',

  // Connection settings
  GET_CONNECTION_SETTINGS: 'roon:getConnectionSettings',
  SET_CONNECTION_SETTINGS: 'roon:setConnectionSettings',
  TEST_CONNECTION: 'roon:testConnection',
  RECONNECT: 'roon:reconnect',

  // Zone and playback data
  LIST_ZONES: 'roon:listZones',
  GET_ZONE_NOW_PLAYING: 'roon:getZoneNowPlaying',
  REFRESH_NOW_PLAYING: 'roon:refreshNowPlaying',

  // Profile management
  LIST_PROFILES: 'roon:listProfiles',
  SWITCH_PROFILE: 'roon:switchProfile',
  GET_CURRENT_PROFILE: 'roon:getCurrentProfile',

  // Music browsing and selection
  LIST_GENRES: 'roon:listGenres',
  GET_SUBGENRES: 'roon:getSubgenres',
  PLAY_RANDOM_ALBUM: 'roon:playRandomAlbum',
  PLAY_ALBUM_BY_NAME: 'roon:playAlbumByName',
  PLAY_RANDOM_ALBUM_BY_ARTIST: 'roon:playRandomAlbumByArtist',

  // Media and transport controls
  GET_IMAGE: 'roon:getImage',
  TRANSPORT_CONTROL: 'roon:transport:control',
  SEEK: 'roon:seek',
  CHANGE_VOLUME: 'roon:changeVolume',
  MUTE_TOGGLE: 'roon:muteToggle',

  // Activity persistence
  GET_ACTIVITY: 'roon:getActivity',
  ADD_ACTIVITY: 'roon:addActivity',
  CLEAR_ACTIVITY: 'roon:clearActivity',
  REMOVE_ACTIVITY: 'roon:removeActivity',
};

// Double-click guards for playback actions. Tracked per zone, so one
// device starting playback never blocks another device's zone.
const RATE_LIMITS_MS = {
  PLAY_RANDOM_ALBUM: 500,
  PLAY_ALBUM_BY_NAME: 500,
  PLAY_RANDOM_ALBUM_BY_ARTIST: 500,
};

function createRateLimitedHandler(channel, intervalMs, handler) {
  const lastCalledByZone = new Map();

  return async (...args) => {
    const zoneKey = RoonService.getSelectedZoneId() || '';
    const now = Date.now();
    if (now - (lastCalledByZone.get(zoneKey) || 0) < intervalMs) {
      throw new Error(`Rate limit exceeded for ${channel}`);
    }

    lastCalledByZone.set(zoneKey, now);
    return handler(...args);
  };
}

/**
 * Logs and rethrows errors from a handler body
 * @param {string} message - Log prefix
 * @param {Function} fn - Async function to run
 */
async function logErrors(message, fn) {
  try {
    return await fn();
  } catch (error) {
    console.error(`${message}:`, error);
    throw error;
  }
}

/**
 * Finds the zone object the caller controls (see RoonService.getSelectedZoneId)
 */
function getSelectedZone() {
  const selectedZoneId = RoonService.getSelectedZoneId();
  return RoonService.getRawZones().find(z => z.zone_id === selectedZoneId);
}

// ==================== STATE & CONFIGURATION ====================

function stateHandlers(emit) {
  return {
    /** Returns current application state including pairing status and settings */
    [CHANNELS.GET_STATE]: () => ({
      paired: !!RoonService.getCore(),
      coreName: RoonService.getCore()?.display_name,
      lastZoneId: RoonService.getSelectedZoneId(),
      filters: RoonService.getFilters(),
    }),

    /** Selects a different output zone and immediately emits its now playing info */
    [CHANNELS.SELECT_ZONE]: zoneId => {
      if (!Validators.isNonEmptyString(zoneId)) {
        throw new Error('Invalid zone ID: must be a non-empty string');
      }

      RoonService.setLastZone(zoneId);

      const nowPlaying = RoonService.getZoneNowPlaying(zoneId);
      if (nowPlaying) {
        emit({ type: 'nowPlaying', meta: nowPlaying, zoneId });
      }
    },

    /** Gets current genre filter settings */
    [CHANNELS.GET_FILTERS]: () => RoonService.getFilters(),

    /** Updates genre filter settings */
    [CHANNELS.SET_FILTERS]: filters => {
      if (!Validators.isObject(filters)) {
        throw new Error('Invalid filters: must be an object');
      }

      if (
        filters.genres !== undefined &&
        !Validators.isStringArray(filters.genres)
      ) {
        throw new Error(
          'Invalid filters.genres: must be an array of strings with max 100 items'
        );
      }

      if (
        filters.excludedArtists !== undefined &&
        !Validators.isArtistArray(filters.excludedArtists)
      ) {
        throw new Error(
          'Invalid filters.excludedArtists: must be an array of strings with max 100 items'
        );
      }

      return RoonService.setFilters(filters);
    },
  };
}

// ==================== CONNECTION SETTINGS ====================

function parsePort(port) {
  const portNum = parseInt(port, 10);
  if (isNaN(portNum) || portNum < 1 || portNum > 65535) {
    throw new Error('Invalid port: must be a number between 1 and 65535');
  }
  return portNum;
}

function connectionHandlers() {
  return {
    /** Gets current connection settings { mode, host, port } */
    [CHANNELS.GET_CONNECTION_SETTINGS]: () =>
      RoonService.getConnectionSettings(),

    /** Updates connection settings { mode, host, port } */
    [CHANNELS.SET_CONNECTION_SETTINGS]: settings => {
      if (!Validators.isObject(settings)) {
        throw new Error('Invalid settings: must be an object');
      }

      if (
        settings.mode !== undefined &&
        settings.mode !== 'auto' &&
        settings.mode !== 'manual'
      ) {
        throw new Error("Invalid mode: must be 'auto' or 'manual'");
      }

      if (
        settings.host !== undefined &&
        settings.host !== null &&
        (typeof settings.host !== 'string' || settings.host.length > 255)
      ) {
        throw new Error(
          'Invalid host: must be a string with max 255 characters'
        );
      }

      const validated = { ...settings };
      if (settings.port !== undefined) {
        validated.port = parsePort(settings.port);
      }

      return logErrors('Failed to set connection settings', () =>
        RoonService.setConnectionSettings(validated)
      );
    },

    /** Tests a connection to a Roon Core without changing settings */
    [CHANNELS.TEST_CONNECTION]: (host, port) => {
      if (!Validators.isNonEmptyString(host, 255)) {
        throw new Error(
          'Invalid host: must be a non-empty string with max 255 characters'
        );
      }

      const portNum = port !== undefined ? parsePort(port) : 9330;

      return logErrors('Connection test failed', () =>
        RoonService.testConnection(host, portNum)
      );
    },

    /** Reconnects to Roon using current settings */
    [CHANNELS.RECONNECT]: () =>
      logErrors('Reconnection failed', () => {
        RoonService.reconnect();
        return { success: true };
      }),
  };
}

// ==================== ZONE & PLAYBACK DATA ====================

function zoneHandlers(emit) {
  return {
    /** Returns list of available output zones */
    [CHANNELS.LIST_ZONES]: () => RoonService.getZonesCache(),

    /** Gets now playing information for a specific zone */
    [CHANNELS.GET_ZONE_NOW_PLAYING]: zoneId =>
      RoonService.getZoneNowPlaying(zoneId),

    /** Refreshes and emits now playing for the current zone (used on startup) */
    [CHANNELS.REFRESH_NOW_PLAYING]: () => {
      const selectedZoneId = RoonService.getSelectedZoneId();
      if (!selectedZoneId) {
        console.log('[refreshNowPlaying] No zone selected');
        return null;
      }

      const nowPlaying = RoonService.getZoneNowPlaying(selectedZoneId);
      if (nowPlaying) {
        emit({ type: 'nowPlaying', meta: nowPlaying, zoneId: selectedZoneId });
      }

      return nowPlaying;
    },
  };
}

// ==================== PROFILE MANAGEMENT ====================

function profileHandlers() {
  return {
    /** Returns list of available profiles */
    [CHANNELS.LIST_PROFILES]: () =>
      logErrors('Failed to list profiles', () => RoonService.listProfiles()),

    /** Switches to a different profile */
    [CHANNELS.SWITCH_PROFILE]: profileName => {
      if (!Validators.isNonEmptyString(profileName)) {
        throw new Error('Invalid profile name: must be a non-empty string');
      }

      return logErrors('Failed to switch profile', () =>
        RoonService.switchProfile(profileName)
      );
    },

    /** Gets the currently selected profile name */
    [CHANNELS.GET_CURRENT_PROFILE]: () => RoonService.getCurrentProfile(),
  };
}

// ==================== MUSIC BROWSING & SELECTION ====================

function musicHandlers() {
  return {
    /**
     * Returns list of available genres with album counts.
     * Not rate-limited: browse calls are serialized and genres are cached.
     */
    [CHANNELS.LIST_GENRES]: () =>
      logErrors('Failed to list genres', () => RoonService.listGenres()),

    /** Fetches subgenres for a specific genre */
    [CHANNELS.GET_SUBGENRES]: genreTitle => {
      if (!Validators.isNonEmptyString(genreTitle, 500)) {
        throw new Error(
          'Invalid genre title: must be a non-empty string with max 500 characters'
        );
      }

      return logErrors(`Failed to get subgenres for ${genreTitle}`, () =>
        RoonService.getSubgenres(genreTitle)
      );
    },

    /** Picks and plays a random album based on genre filters */
    [CHANNELS.PLAY_RANDOM_ALBUM]: createRateLimitedHandler(
      CHANNELS.PLAY_RANDOM_ALBUM,
      RATE_LIMITS_MS.PLAY_RANDOM_ALBUM,
      genres => {
        if (!Validators.isGenreArray(genres)) {
          throw new Error(
            'Invalid genres: must be an array of genre objects or strings with max 100 items'
          );
        }

        return logErrors('Failed to play random album', () =>
          RoonService.pickRandomAlbumAndPlay(genres)
        );
      }
    ),

    /** Plays a specific album by name and artist */
    [CHANNELS.PLAY_ALBUM_BY_NAME]: createRateLimitedHandler(
      CHANNELS.PLAY_ALBUM_BY_NAME,
      RATE_LIMITS_MS.PLAY_ALBUM_BY_NAME,
      (albumTitle, artistName) => {
        if (!Validators.isNonEmptyString(albumTitle, 500)) {
          throw new Error(
            'Invalid album title: must be a non-empty string with max 500 characters'
          );
        }

        if (!Validators.isNonEmptyString(artistName, 500)) {
          throw new Error(
            'Invalid artist name: must be a non-empty string with max 500 characters'
          );
        }

        return logErrors('Failed to play album by name', () =>
          RoonService.playAlbumByName(albumTitle, artistName)
        );
      }
    ),

    /** Plays a random album by the specified artist (excluding current album) */
    [CHANNELS.PLAY_RANDOM_ALBUM_BY_ARTIST]: createRateLimitedHandler(
      CHANNELS.PLAY_RANDOM_ALBUM_BY_ARTIST,
      RATE_LIMITS_MS.PLAY_RANDOM_ALBUM_BY_ARTIST,
      (artistName, currentAlbum) => {
        if (!Validators.isNonEmptyString(artistName, 500)) {
          throw new Error(
            'Invalid artist name: must be a non-empty string with max 500 characters'
          );
        }

        if (
          currentAlbum !== null &&
          currentAlbum !== undefined &&
          !Validators.isNonEmptyString(currentAlbum, 500)
        ) {
          throw new Error(
            'Invalid current album: must be null or a non-empty string with max 500 characters'
          );
        }

        return logErrors('Failed to play random album by artist', () =>
          RoonService.playRandomAlbumByArtist(artistName, currentAlbum)
        );
      }
    ),
  };
}

// ==================== MEDIA & TRANSPORT CONTROLS ====================

function mediaHandlers() {
  return {
    /** Retrieves album art as a data URL (null on any failure) */
    [CHANNELS.GET_IMAGE]: async (imageKey, options) => {
      if (!Validators.isNonEmptyString(imageKey, 500)) {
        console.error('Invalid image key: must be a non-empty string');
        return null;
      }

      if (options !== undefined && !Validators.isObject(options)) {
        console.error('Invalid image options: must be an object');
        return null;
      }

      try {
        return await RoonService.getImageDataUrl(imageKey, options);
      } catch (error) {
        console.error('Failed to get image:', error);
        return null;
      }
    },

    /** Sends transport control commands (play, pause, next, previous) */
    [CHANNELS.TRANSPORT_CONTROL]: action => {
      if (!Validators.isValidTransportAction(action)) {
        throw new Error(
          `Invalid transport action: must be one of ${VALID_TRANSPORT_ACTIONS.join(', ')}`
        );
      }

      return new Promise((resolve, reject) => {
        const zone = getSelectedZone();
        if (!zone) {
          return reject(new Error('Selected zone not found'));
        }

        const transport = RoonService.getTransport();
        if (!transport) {
          return reject(new Error('Transport service not available'));
        }

        transport.control(zone, action, error => {
          if (error) {
            console.error(`Transport control '${action}' failed:`, error);
            reject(error);
          } else {
            resolve();
          }
        });
      });
    },

    /** Seeks to a specific position in the currently playing track */
    [CHANNELS.SEEK]: seconds => {
      if (!Validators.isValidSeekPosition(seconds)) {
        throw new Error('Invalid seek position: must be a non-negative number');
      }

      const selectedZoneId = RoonService.getSelectedZoneId();
      if (!selectedZoneId) {
        throw new Error('No zone selected');
      }

      return logErrors('Seek failed', () =>
        RoonService.seekToPosition(selectedZoneId, seconds)
      );
    },

    /** Changes the volume of the currently selected zone */
    [CHANNELS.CHANGE_VOLUME]: volumeValue => {
      if (!Validators.isValidVolume(volumeValue)) {
        throw new Error(
          `Invalid volume value: must be a number between ${MIN_VOLUME} and ${MAX_VOLUME}`
        );
      }

      return new Promise((resolve, reject) => {
        const output = getSelectedZone()?.outputs?.[0];
        if (!output?.volume) {
          return reject(new Error('Output not found or has no volume control'));
        }

        const transport = RoonService.getTransport();
        if (!transport) {
          return reject(new Error('Transport service not available'));
        }

        const newVolume = parseInt(volumeValue, 10);

        transport.change_volume(output, 'absolute', newVolume, error => {
          if (error) {
            console.error('Volume change failed:', error);
            reject(new Error(`Volume change failed: ${error}`));
          } else {
            resolve({ success: true });
          }
        });
      });
    },

    /** Toggles mute state of the currently selected zone's output */
    [CHANNELS.MUTE_TOGGLE]: () =>
      new Promise((resolve, reject) => {
        const output = getSelectedZone()?.outputs?.[0];
        if (!output?.volume) {
          return reject(new Error('Output not found or has no volume control'));
        }

        const transport = RoonService.getTransport();
        if (!transport) {
          return reject(new Error('Transport service not available'));
        }

        const action = output.volume.is_muted ? 'unmute' : 'mute';

        transport.mute(output, action, error => {
          if (error) {
            console.error('Mute toggle failed:', error);
            reject(new Error(`Mute toggle failed: ${error}`));
          } else {
            resolve({ success: true, action });
          }
        });
      }),
  };
}

// ==================== ACTIVITY ====================

function activityHandlers(store) {
  const activityService = new ActivityService(store);

  return {
    /** Gets all activity items (empty list on failure) */
    [CHANNELS.GET_ACTIVITY]: () => {
      try {
        return activityService.getAll();
      } catch (error) {
        console.error('Failed to get activity:', error);
        return [];
      }
    },

    /** Adds a new activity item */
    [CHANNELS.ADD_ACTIVITY]: activityItem =>
      logErrors('Failed to add activity', () =>
        activityService.add(activityItem)
      ),

    /** Clears all activity items */
    [CHANNELS.CLEAR_ACTIVITY]: () =>
      logErrors('Failed to clear activity', () => activityService.clear()),

    /** Removes a single activity item by ID */
    [CHANNELS.REMOVE_ACTIVITY]: itemId =>
      logErrors('Failed to remove activity item', () =>
        activityService.remove(itemId)
      ),
  };
}

// ==================== PUBLIC API ====================

/**
 * Creates the full handler table
 * @param {Object} options
 * @param {Object} options.store - Persistent store with get/set
 * @param {Function} options.emit - Sends a 'roon:event' payload to connected UIs
 * @returns {Object<string, Function>} Map of channel name → async handler(...args).
 *   Every handler returns a Promise; validation failures reject rather than throw.
 */
export function createHandlers({ store, emit }) {
  if (!store) {
    throw new Error('Store instance is required for handlers');
  }
  if (typeof emit !== 'function') {
    throw new Error('emit function is required for handlers');
  }

  const handlers = {
    ...stateHandlers(emit),
    ...connectionHandlers(),
    ...zoneHandlers(emit),
    ...profileHandlers(),
    ...musicHandlers(),
    ...mediaHandlers(),
    ...activityHandlers(store),
  };

  return Object.fromEntries(
    Object.entries(handlers).map(([channel, handler]) => [
      channel,
      async (...args) => handler(...args),
    ])
  );
}
