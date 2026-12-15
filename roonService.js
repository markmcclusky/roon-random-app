/**
 * Roon Service - Core integration with Roon's API
 *
 * This module handles all communication with Roon Labs' music server including:
 * - Core connection and pairing
 * - Zone management and transport controls
 * - Music browsing and random album selection
 * - Image retrieval and caching
 * - Session management and play history
 */

import fs from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';

import RoonApi from 'node-roon-api';
import RoonApiBrowse from 'node-roon-api-browse';
import RoonApiTransport from 'node-roon-api-transport';
import RoonApiImage from 'node-roon-api-image';
import WebSocket from 'ws';

import { findItemCaseInsensitive, createAlbumKey } from './roonHelpers.js';
import { LRUImageCache } from './imageCache.js';
import { createBrowseLock, withTimeout } from './browseLock.js';
import { getRequestZoneId, runWithZone } from './zoneContext.js';
import {
  BROWSE_COUNT_SMALL,
  BROWSE_COUNT_MEDIUM,
  BROWSE_COUNT_LARGE,
  SUBGENRE_MIN_ALBUMS,
  EXPANDABLE_GENRE_MIN_ALBUMS,
} from './renderer/constants/browse.js';

// ==================== CONSTANTS ====================

const GENRE_CACHE_DURATION = 3600 * 1000; // 1 hour in milliseconds
const MAX_RANDOM_ATTEMPTS = 50; // Maximum attempts to find unplayed album
const BROWSE_PAGE_SIZE = 200; // Number of items to fetch per browse request
const DEFAULT_IMAGE_SIZE = 512; // Default image dimensions
const MAX_SESSION_HISTORY = 1000; // Maximum albums to remember in session history
const MAX_PAGINATION_ITERATIONS = 100; // Safety limit for pagination loops
const BROWSE_TIMEOUT_MS = 30 * 1000; // Max wait for a single browse/load call

// Persisted state (token) storage — lives in a writable, stable location
let ROON_DATA_DIR;
let ROON_CONFIG_PATH;
let runtime;
let safeStorage;

// In-memory config cache for synchronous Roon API callbacks
let configCache = null;
let configWritePending = false;
let configDirty = false;

function queueConfigWrite() {
  if (configWritePending || !configDirty) {
    return;
  }

  configWritePending = true;
  configDirty = false;

  writeConfigFile(configCache)
    .catch(error => {
      console.error('Background config write failed:', error);
    })
    .finally(() => {
      configWritePending = false;
      queueConfigWrite();
    });
}

// ==================== ENCRYPTION HELPERS ====================

/**
 * Encrypts Roon tokens using OS-level encryption (macOS Keychain)
 * @param {Object} tokens - Token object to encrypt
 * @returns {Object} Encrypted token object with metadata
 */
function encryptTokens(tokens) {
  if (!tokens || typeof tokens !== 'object') {
    return tokens;
  }

  // Check if encryption is available
  if (!safeStorage.isEncryptionAvailable()) {
    console.warn('Encryption not available, storing tokens in plain text');
    return tokens;
  }

  try {
    const tokensJson = JSON.stringify(tokens);
    const encrypted = safeStorage.encryptString(tokensJson);

    return {
      _encrypted: true,
      _version: 1,
      data: encrypted.toString('base64'),
    };
  } catch (error) {
    console.error('Failed to encrypt tokens:', error);
    return tokens; // Fall back to plain text on error
  }
}

/**
 * Decrypts Roon tokens encrypted with OS-level encryption
 * @param {Object} encryptedTokens - Encrypted token object
 * @returns {Object} Decrypted token object
 */
function decryptTokens(encryptedTokens) {
  // Not encrypted - return as-is
  if (!encryptedTokens || !encryptedTokens._encrypted) {
    return encryptedTokens;
  }

  // Check if encryption is available
  if (!safeStorage.isEncryptionAvailable()) {
    console.error('Encryption not available, cannot decrypt tokens');
    return null;
  }

  try {
    const encrypted = Buffer.from(encryptedTokens.data, 'base64');
    const decrypted = safeStorage.decryptString(encrypted);
    return JSON.parse(decrypted);
  } catch (error) {
    console.error('Failed to decrypt tokens:', error);
    return null;
  }
}

/**
 * Reads configuration file asynchronously
 * @returns {Promise<Object>} Configuration object
 */
// Note: Currently unused - Roon API handles config management internally
// Keeping for potential future use with manual configuration
// async function readConfigFile() {
//   try {
//     const data = await fsPromises.readFile(ROON_CONFIG_PATH, 'utf8');
//     return JSON.parse(data);
//   } catch (error) {
//     if (error.code === 'ENOENT') {
//       // File doesn't exist, return empty config
//       return {};
//     }
//     console.error('Failed to read config file:', error);
//     return {};
//   }
// }

/**
 * Writes configuration file atomically to prevent corruption
 * Uses write-to-temp-then-rename pattern for atomic operation
 * Automatically encrypts Roon tokens using OS-level encryption
 * @param {Object} obj - Configuration object to write
 * @returns {Promise<void>}
 */
async function writeConfigFile(obj) {
  try {
    // Ensure directory exists
    await fsPromises.mkdir(ROON_DATA_DIR, { recursive: true });

    // Clone object to avoid mutating the original
    const configToSave = JSON.parse(JSON.stringify(obj));

    // Encrypt tokens if present
    if (configToSave.roonstate?.tokens) {
      configToSave.roonstate.tokens = encryptTokens(
        configToSave.roonstate.tokens
      );
      console.log('Encrypted Roon tokens for storage');
    }

    // Write to temporary file first
    const tempPath = `${ROON_CONFIG_PATH}.tmp`;
    const content = JSON.stringify(configToSave, null, 2);
    await fsPromises.writeFile(tempPath, content, 'utf8');

    // Atomic rename (if power loss happens here, temp file exists, original is intact)
    await fsPromises.rename(tempPath, ROON_CONFIG_PATH);
  } catch (error) {
    console.error('Failed to write config file:', error);
    throw new Error(`Unable to save configuration: ${error.message}`);
  }
}

/**
 * Loads config cache on first access (synchronous for Roon API)
 * Automatically decrypts encrypted tokens and migrates plain-text tokens
 * @returns {Object} Cached configuration
 */
function loadConfigCacheSync() {
  if (!configCache) {
    // First load - must be synchronous for Roon API initialization
    try {
      const data = fs.readFileSync(ROON_CONFIG_PATH, 'utf8');
      configCache = JSON.parse(data);

      // Decrypt tokens if encrypted, or migrate plain-text tokens
      if (configCache.roonstate?.tokens) {
        const tokens = configCache.roonstate.tokens;

        if (tokens._encrypted) {
          // Already encrypted - decrypt for use
          const decrypted = decryptTokens(tokens);
          if (decrypted) {
            configCache.roonstate.tokens = decrypted;
            console.log('Decrypted Roon tokens from storage');
          } else {
            console.error('Failed to decrypt tokens, Roon pairing may be lost');
            configCache.roonstate.tokens = {};
          }
        } else {
          // Plain text tokens found - auto-migrate to encrypted
          console.log(
            '⚠️  Plain-text tokens detected, auto-migrating to encrypted storage...'
          );

          // Store original tokens
          const plainTextTokens = { ...tokens };

          // Trigger async migration (don't block startup)
          setTimeout(() => {
            const migratedConfig = { ...configCache };
            migratedConfig.roonstate.tokens = plainTextTokens;

            writeConfigFile(migratedConfig)
              .then(() => {
                console.log(
                  '✅ Successfully migrated tokens to encrypted storage'
                );
              })
              .catch(error => {
                console.error('❌ Failed to migrate tokens:', error);
              });
          }, 0);
        }
      }
    } catch {
      configCache = {};
    }
  }
  return configCache;
}

// Extension identification for Roon
const EXTENSION_CONFIG = {
  extension_id: 'com.markmcc.roonrandom',
  display_name: 'Roon Random Album',
  publisher: 'Mark McClusky',
  email: 'mark@mcclusky.com',
  website: 'https://github.com/markmcclusky/roon-random-app',
  log_level: 'none',
};

// ==================== STATE VARIABLES ====================

// Core Roon API instances
let roon = null;
let core = null;
let browseService = null;
let transportService = null;

// Manual connection state
let _manualConnection = null; // Holds the moo object for manual connections (prefixed to indicate internal use)
let manualConnectionRetryTimer = null;
const MANUAL_CONNECTION_RETRY_DELAY = 5000; // 5 seconds between retries
const MAX_MANUAL_CONNECTION_RETRIES = 3;
let manualConnectionRetryCount = 0;

// Zone and playback state
let zonesCache = [];
let zonesRaw = [];
const lastNowPlayingByZone = Object.create(null);

// Genre caching
let genresCache = null;
let genresCacheTime = null;
let genreFetchPromise = null; // Prevents concurrent API calls

// Image caching (LRU cache for album art)
const imageCache = new LRUImageCache(100); // Up to 100 images (~5-10MB of JPEG bytes)

// Profile caching
let profilesCache = null;
let currentProfile = null;

// Session management
const playedThisSession = new Set();
const artistSessionHistory = new Map();

// Artist operation queue (replaces isDeepDiveInProgress)
const artistOperationQueue = [];
let isProcessingArtistQueue = false;
const MAX_ARTIST_QUEUE_SIZE = 3; // Prevent queue overflow from repeated clicks

// IPC communication
let store = null;

// ==================== HELPER FUNCTIONS ====================

/**
 * Sends an event to connected UIs via the runtime-supplied emitter
 * @param {Object} payload - Event data to send
 */
function emitEvent(payload) {
  if (!runtime?.emit) return;
  try {
    runtime.emit(payload);
  } catch (error) {
    console.warn('[emitEvent] Failed to emit event:', error?.message || error);
  }
}

/**
 * Emits current zones list to the renderer
 */
function emitZones() {
  emitEvent({ type: 'zones', zones: zonesCache });
}

/**
 * Emits current profiles list to the renderer
 */
function emitProfiles() {
  emitEvent({
    type: 'profiles',
    profiles: profilesCache,
    currentProfile,
  });
}

// Serializes multi-step browse workflows (see browseLock.js)
const withBrowseLock = createBrowseLock();

/**
 * Promisified version of browse.browse()
 * @param {Object} options - Browse options
 * @returns {Promise<Object>} Browse result
 */
function browseAsync(options) {
  const request = new Promise((resolve, reject) => {
    browseService.browse(options, (error, result) => {
      if (error) reject(error);
      else resolve(result || {});
    });
  });
  return withTimeout(request, BROWSE_TIMEOUT_MS, 'Roon browse');
}

/**
 * Promisified version of browse.load()
 * @param {Object} options - Load options
 * @returns {Promise<Object>} Load result
 */
function loadAsync(options) {
  const request = new Promise((resolve, reject) => {
    browseService.load(options, (error, result) => {
      if (error) reject(error);
      else resolve(result || {});
    });
  });
  return withTimeout(request, BROWSE_TIMEOUT_MS, 'Roon load');
}

// ==================== NOW PLAYING MANAGEMENT ====================

/**
 * Emits now playing information if it has changed
 * @param {string} zoneId - Zone identifier
 * @param {Object} meta - Track metadata
 */
function maybeEmitNowPlaying(zoneId, meta) {
  if (!zoneId || !meta) return;

  const key = [meta.song, meta.artist, meta.album].join('||');
  if (lastNowPlayingByZone[zoneId] === key) return;

  lastNowPlayingByZone[zoneId] = key;
  emitEvent({ type: 'nowPlaying', meta, zoneId });
}

/**
 * Extracts now playing information from a zone
 * @param {string} zoneId - Zone identifier
 * @returns {Object|null} Now playing metadata or null
 */
export function getZoneNowPlaying(zoneId) {
  const zone = (zonesRaw || []).find(z => z.zone_id === zoneId);
  if (!zone) return null;

  const nowPlaying = zone.now_playing;
  if (!nowPlaying) return null;

  const song = nowPlaying?.three_line?.line1 || null;
  const artist = nowPlaying?.three_line?.line2 || null;
  const album = nowPlaying?.three_line?.line3 || null;

  // Only return null if we have absolutely no meaningful data
  if (!song && !artist && !album) return null;

  return {
    song,
    artist,
    album,
    image_key: nowPlaying?.image_key || null,
    seek_position: nowPlaying?.seek_position || null,
    length: nowPlaying?.length || null,
  };
}

// ==================== CORE CONNECTION MANAGEMENT ====================

/**
 * Creates and configures the RoonApi instance
 * @returns {RoonApi} Configured Roon API instance
 */
function createRoonApi() {
  return new RoonApi({
    ...EXTENSION_CONFIG,
    ...runtime.extensionIdentity,
    display_version: runtime.appVersion,

    // Persist the pairing token + paired_core_id in userData/config.json
    // These callbacks must be synchronous (Roon API requirement)
    // We use in-memory cache and write async in background
    get_persisted_state: () => {
      const cfg = loadConfigCacheSync();
      return cfg.roonstate || {};
    },
    set_persisted_state: state => {
      // Update cache immediately (synchronous)
      if (!configCache) {
        configCache = {};
      }
      configCache.roonstate = state; // { tokens: { [core_id]: token }, paired_core_id: "..." }

      // Write to disk asynchronously in background (non-blocking)
      configDirty = true;
      queueConfigWrite();
    },

    core_paired: handleCorePaired,
    core_unpaired: handleCoreUnpaired,
  });
}

/**
 * Handles manual connection closure - attempts reconnection
 */
function handleManualConnectionClosed() {
  console.log('[Manual Connection] Connection closed');
  _manualConnection = null;

  // If we still have a core, the pairing is intact - just need to reconnect
  if (core) {
    console.log('[Manual Connection] Core was paired, connection lost');
    handleCoreUnpaired();
  }

  // Attempt reconnection if we haven't exceeded retry limit
  const connectionSettings = store.get('connectionSettings');
  if (
    connectionSettings?.mode === 'manual' &&
    connectionSettings?.host &&
    manualConnectionRetryCount < MAX_MANUAL_CONNECTION_RETRIES
  ) {
    manualConnectionRetryCount++;
    console.log(
      `[Manual Connection] Scheduling reconnection attempt ${manualConnectionRetryCount}/${MAX_MANUAL_CONNECTION_RETRIES}`
    );

    manualConnectionRetryTimer = setTimeout(() => {
      console.log('[Manual Connection] Attempting reconnection...');
      connectManually(connectionSettings.host, connectionSettings.port || 9330);
    }, MANUAL_CONNECTION_RETRY_DELAY);
  } else if (manualConnectionRetryCount >= MAX_MANUAL_CONNECTION_RETRIES) {
    console.log(
      '[Manual Connection] Max retries exceeded, emitting connection failure'
    );
    emitEvent({
      type: 'connectionError',
      error: 'Connection lost and max retries exceeded',
      canRetry: true,
    });
  }
}

/**
 * Handles manual connection error
 * @param {Object} _moo - The moo connection object (unused)
 */
function handleManualConnectionError(_moo) {
  console.error('[Manual Connection] Connection error occurred');
  emitEvent({
    type: 'connectionError',
    error: 'Connection error',
    canRetry: true,
  });
}

/**
 * Connects to Roon Core manually via WebSocket
 * @param {string} host - IP address or hostname
 * @param {number} port - Port number (default 9330)
 */
function connectManually(host, port = 9330) {
  if (!roon) {
    roon = createRoonApi();
    roon.init_services({
      required_services: [RoonApiBrowse, RoonApiTransport, RoonApiImage],
    });
  }

  console.log(`[Manual Connection] Connecting to ${host}:${port}`);
  emitEvent({
    type: 'connectionStatus',
    status: 'connecting',
    host,
    port,
  });

  try {
    _manualConnection = roon.ws_connect({
      host,
      port,
      onclose: handleManualConnectionClosed,
      onerror: handleManualConnectionError,
    });

    // Reset retry count on successful connection initiation
    // (actual success is determined by core_paired callback)
  } catch (error) {
    console.error('[Manual Connection] Failed to connect:', error);
    emitEvent({
      type: 'connectionError',
      error: error.message || 'Failed to connect',
      canRetry: true,
    });
  }
}

/**
 * Stops auto-discovery if running
 */
function stopDiscovery() {
  if (roon?._sood) {
    console.log('[Connection] Stopping auto-discovery');
    if (roon.scanIntervalId) {
      clearInterval(roon.scanIntervalId);
      roon.scanIntervalId = null;
    }
    roon._sood = null;
    roon._sood_conns = {};
  }
}

/**
 * Cleans up manual connection state
 */
function cleanupManualConnection() {
  if (manualConnectionRetryTimer) {
    clearTimeout(manualConnectionRetryTimer);
    manualConnectionRetryTimer = null;
  }
  manualConnectionRetryCount = 0;
  _manualConnection = null;
}

/**
 * Initializes and starts Roon API connection based on settings
 */
function connectToRoon() {
  // Clean up any existing state
  cleanupManualConnection();
  stopDiscovery();

  roon = createRoonApi();

  roon.init_services({
    required_services: [RoonApiBrowse, RoonApiTransport, RoonApiImage],
  });

  // Check connection settings from store
  const connectionSettings = store.get('connectionSettings');

  if (connectionSettings?.mode === 'manual' && connectionSettings?.host) {
    console.log(
      `[Connection] Using manual connection to ${connectionSettings.host}:${connectionSettings.port || 9330}`
    );
    connectManually(connectionSettings.host, connectionSettings.port || 9330);
  } else {
    console.log('[Connection] Using auto-discovery');
    emitEvent({
      type: 'connectionStatus',
      status: 'discovering',
    });
    roon.start_discovery();
  }
}

/**
 * Handles successful core pairing
 * @param {Object} coreInstance - Roon core instance
 */
function handleCorePaired(coreInstance) {
  console.log('[TIMING] 🔌 Core paired:', coreInstance.display_name);
  console.time('[TIMING] handleCorePaired');

  // Reset manual connection retry count on successful pairing
  manualConnectionRetryCount = 0;

  core = coreInstance;
  browseService = core.services.RoonApiBrowse;
  transportService = core.services.RoonApiTransport;

  // Subscribe to zone changes
  transportService.subscribe_zones(handleZoneUpdates);

  // Load profiles
  console.time('[TIMING] handleCorePaired: listProfiles');
  listProfiles()
    .then(() => {
      console.timeEnd('[TIMING] handleCorePaired: listProfiles');
      emitProfiles();
    })
    .catch(error => {
      console.timeEnd('[TIMING] handleCorePaired: listProfiles');
      console.error('Failed to load profiles on connect:', error);
    });

  // Get connection mode to include in event
  const connectionSettings = store.get('connectionSettings');
  const isManualConnection = connectionSettings?.mode === 'manual';

  emitEvent({
    type: 'core',
    status: 'paired',
    coreDisplayName: core.display_name,
    connectionMode: isManualConnection ? 'manual' : 'auto',
  });

  console.timeEnd('[TIMING] handleCorePaired');
}

/**
 * Handles core disconnection
 */
function handleCoreUnpaired() {
  emitEvent({ type: 'core', status: 'unpaired' });

  // Reset state
  core = null;
  browseService = null;
  transportService = null;
  zonesCache = [];
  zonesRaw = [];
  profilesCache = null;
  currentProfile = null;

  // Clear image cache to free memory
  imageCache.clear();

  emitZones();
  emitProfiles();
}

/**
 * Handles zone subscription updates
 * @param {string} response - Response type ('Subscribed' or 'Changed')
 * @param {Object} data - Zone data
 */
function handleZoneUpdates(response, data) {
  if (response === 'Subscribed') {
    zonesRaw = Array.isArray(data?.zones) ? data.zones : [];

    // Add initial now playing fetch after subscription with small delay for UI readiness
    setTimeout(emitNowPlayingForAllZones, 100);
  } else if (response === 'Changed') {
    if (Array.isArray(data?.zones)) {
      zonesRaw = data.zones;
    } else if (Array.isArray(data?.zones_changed)) {
      // Merge changed zones with existing data
      const zonesById = new Map(zonesRaw.map(z => [z.zone_id, z]));
      data.zones_changed.forEach(zone => zonesById.set(zone.zone_id, zone));
      zonesRaw = Array.from(zonesById.values());
    }

    // Handle seek position changes. Emitted for every zone: each UI shows
    // only its own selected zone (web clients may each select a different one)
    if (Array.isArray(data?.zones_seek_changed)) {
      data.zones_seek_changed.forEach(seekUpdate => {
        emitEvent({
          type: 'seekPosition',
          zoneId: seekUpdate.zone_id,
          seek_position: seekUpdate.seek_position,
          queue_time_remaining: seekUpdate.queue_time_remaining,
        });
      });
    }
  }

  // Update simplified zones cache for UI
  zonesCache = zonesRaw.map(zone => ({
    id: zone.zone_id,
    name: zone.display_name,
    state: zone.state,
    volume: zone.outputs?.[0]?.volume || null,
  }));

  // Set default zone if none selected
  if (!store.get('lastZoneId') && zonesCache.length) {
    store.set('lastZoneId', zonesCache[0].id);
  }

  emitZones();

  // Check for now playing updates (for zone changes after initial subscription)
  if (response === 'Changed') {
    emitNowPlayingForAllZones();
  }
}

/**
 * Emits now playing for every zone whose track changed since last emitted
 * (maybeEmitNowPlaying de-duplicates per zone)
 */
function emitNowPlayingForAllZones() {
  for (const zone of zonesRaw || []) {
    const nowPlaying = getZoneNowPlaying(zone.zone_id);
    if (nowPlaying) {
      maybeEmitNowPlaying(zone.zone_id, nowPlaying);
    }
  }
}

// ==================== PROFILE MANAGEMENT ====================

/**
 * Retrieves the list of available profiles
 * @returns {Promise<Array>} Array of profile objects
 */
async function listProfilesUnlocked() {
  console.time('[TIMING] listProfiles');

  // Return cached profiles if available (avoids duplicate slow API calls)
  if (
    profilesCache &&
    Array.isArray(profilesCache) &&
    profilesCache.length > 0
  ) {
    console.log('[TIMING] listProfiles: returning cached data');
    console.timeEnd('[TIMING] listProfiles');
    return profilesCache;
  }

  console.log('[TIMING] listProfiles: fetching from API');

  if (!browseService) {
    throw new Error('Not connected to a Roon Core');
  }

  try {
    // Navigate to Settings > Profile
    await browseAsync({ hierarchy: 'browse', pop_all: true });
    const root = await loadAsync({
      hierarchy: 'browse',
      offset: 0,
      count: BROWSE_COUNT_SMALL,
    });

    // Find Settings node
    const settingsNode = findItemCaseInsensitive(root.items, 'Settings');
    if (!settingsNode?.item_key) {
      throw new Error('Could not locate Settings in this core.');
    }

    await browseAsync({ hierarchy: 'browse', item_key: settingsNode.item_key });
    const settingsItems = await loadAsync({
      hierarchy: 'browse',
      offset: 0,
      count: BROWSE_COUNT_SMALL,
    });

    // Find Profile node
    const profileNode = settingsItems.items?.find(
      item => item.title && item.title.toLowerCase() === 'profile'
    );

    if (!profileNode?.item_key) {
      throw new Error('Could not locate Profile in Settings.');
    }

    // Store current profile from subtitle
    if (profileNode.subtitle) {
      currentProfile = profileNode.subtitle;
    }

    // Browse into Profile
    await browseAsync({ hierarchy: 'browse', item_key: profileNode.item_key });
    const profilesList = await loadAsync({
      hierarchy: 'browse',
      offset: 0,
      count: BROWSE_COUNT_SMALL,
    });

    // Extract profiles
    const profiles = (profilesList.items || []).map(item => ({
      name: item.title,
      itemKey: item.item_key,
      isSelected: item.subtitle === 'selected',
    }));

    // Update cache
    profilesCache = profiles;

    // Set current profile from selected item
    const selectedProfile = profiles.find(p => p.isSelected);
    if (selectedProfile) {
      currentProfile = selectedProfile.name;
    }

    console.timeEnd('[TIMING] listProfiles');
    return profiles;
  } catch (error) {
    console.timeEnd('[TIMING] listProfiles');
    console.error('Failed to load profiles:', error);
    throw error;
  }
}

/**
 * Switches to a different profile
 * @param {string} profileName - The name of the profile to switch to
 * @returns {Promise<Object>} Result with new profile name
 */
async function switchProfileUnlocked(profileName) {
  if (!browseService) {
    throw new Error('Not connected to a Roon Core');
  }

  try {
    // Navigate fresh to Settings > Profile to get current item keys
    await browseAsync({ hierarchy: 'browse', pop_all: true });
    const root = await loadAsync({
      hierarchy: 'browse',
      offset: 0,
      count: BROWSE_COUNT_SMALL,
    });

    // Find Settings node
    const settingsNode = findItemCaseInsensitive(root.items, 'Settings');
    if (!settingsNode?.item_key) {
      throw new Error('Could not locate Settings in this core.');
    }

    await browseAsync({ hierarchy: 'browse', item_key: settingsNode.item_key });
    const settingsItems = await loadAsync({
      hierarchy: 'browse',
      offset: 0,
      count: BROWSE_COUNT_SMALL,
    });

    // Find Profile node
    const profileNode = settingsItems.items?.find(
      item => item.title && item.title.toLowerCase() === 'profile'
    );

    if (!profileNode?.item_key) {
      throw new Error('Could not locate Profile in Settings.');
    }

    // Browse into Profile
    await browseAsync({ hierarchy: 'browse', item_key: profileNode.item_key });
    const profilesList = await loadAsync({
      hierarchy: 'browse',
      offset: 0,
      count: BROWSE_COUNT_SMALL,
    });

    // Extract profiles from the list we already loaded
    const profiles = (profilesList.items || []).map(item => ({
      name: item.title,
      itemKey: item.item_key,
      isSelected: item.subtitle === 'selected',
    }));

    // Find the target profile by name
    const targetProfile = profiles.find(p => p.name === profileName);

    if (!targetProfile?.itemKey) {
      throw new Error(`Profile '${profileName}' not found.`);
    }

    // Browse to the profile's item_key to switch
    await browseAsync({
      hierarchy: 'browse',
      item_key: targetProfile.itemKey,
    });

    // Clear genre cache when switching profiles
    // (different profiles may have different libraries)
    genresCache = null;
    genresCacheTime = null;

    // Update current profile
    currentProfile = profileName;

    // Update the profiles cache with the data we already have
    // (no need to call listProfiles() again - we just navigated through the profiles)
    profilesCache = profiles.map(p => ({
      ...p,
      isSelected: p.name === profileName, // Update selection to reflect the switch
    }));

    // Emit profile update to renderer
    emitProfiles();

    return { success: true, currentProfile };
  } catch (error) {
    console.error('Failed to switch profile:', error);
    throw error;
  }
}

/**
 * Gets the currently selected profile name
 * @returns {string|null} Current profile name or null
 */
export function getCurrentProfile() {
  return currentProfile;
}

/**
 * Gets the cached profiles list
 * @returns {Array|null} Cached profiles array or null
 */
export function getProfilesCache() {
  return profilesCache;
}

// ==================== GENRE MANAGEMENT ====================

/**
 * Retrieves and caches the list of available genres
 * @returns {Promise<Array>} Array of genre objects with title and album count
 */
async function listGenresUnlocked() {
  console.time('[TIMING] listGenres');
  const callId = Math.random().toString(36).substring(7);
  console.log(`[TIMING] listGenres called (ID: ${callId})`);

  // Return cached data if still fresh
  if (genresCache && Date.now() - genresCacheTime < GENRE_CACHE_DURATION) {
    console.log(`[TIMING] listGenres (${callId}): returning cached data`);
    console.timeEnd('[TIMING] listGenres');
    return genresCache;
  }

  // Return in-flight request to prevent parallel fetches (race condition fix)
  if (genreFetchPromise) {
    console.log(`[TIMING] listGenres (${callId}): returning in-flight promise`);
    console.timeEnd('[TIMING] listGenres');
    return genreFetchPromise;
  }

  console.log(
    `[TIMING] listGenres (${callId}): fetching from API (cache miss or stale)`
  );

  if (!browseService) {
    throw new Error('Not connected to a Roon Core');
  }

  // Store the fetch promise to prevent concurrent requests
  genreFetchPromise = (async () => {
    try {
      // Navigate to genres section
      await browseAsync({ hierarchy: 'browse', pop_all: true });
      const root = await loadAsync({
        hierarchy: 'browse',
        offset: 0,
        count: BROWSE_COUNT_LARGE,
      });

      const genresNode = findItemCaseInsensitive(root.items, 'Genres');
      if (!genresNode?.item_key) {
        throw new Error('Could not locate Genres in this core.');
      }

      await browseAsync({ hierarchy: 'browse', item_key: genresNode.item_key });

      // Load all genres with pagination
      const genres = [];
      let offset = 0;
      let iterations = 0;
      const albumCountRegex = /(\d+)\s+Albums?$/;

      while (iterations < MAX_PAGINATION_ITERATIONS) {
        const page = await loadAsync({
          hierarchy: 'browse',
          item_key: genresNode.item_key,
          offset,
          count: BROWSE_PAGE_SIZE,
        });

        const items = page.items || [];
        if (!items.length) break;

        for (const item of items) {
          if (item?.title && item?.subtitle) {
            const match = item.subtitle.match(albumCountRegex);
            const albumCount = match ? parseInt(match[1], 10) : 0;

            // Only include genres with albums
            if (albumCount > 0) {
              genres.push({
                title: item.title.trim(),
                albumCount,
                expandable: albumCount >= EXPANDABLE_GENRE_MIN_ALBUMS,
              });
            }
          }
        }

        offset += items.length;
        iterations++;
      }

      if (iterations >= MAX_PAGINATION_ITERATIONS) {
        console.warn(
          '[listGenres] Pagination limit reached, results may be incomplete'
        );
      }

      // Sort by album count (descending) and remove duplicates
      genres.sort((a, b) => b.albumCount - a.albumCount);

      const uniqueGenres = [];
      const seenTitles = new Set();
      for (const genre of genres) {
        if (!seenTitles.has(genre.title)) {
          uniqueGenres.push(genre);
          seenTitles.add(genre.title);
        }
      }

      // Cache the results
      genresCache = uniqueGenres;
      genresCacheTime = Date.now();

      console.log(
        `[TIMING] listGenres (${callId}): loaded ${uniqueGenres.length} genres`
      );
      console.timeEnd('[TIMING] listGenres');
      return uniqueGenres;
    } catch (error) {
      console.timeEnd('[TIMING] listGenres');
      console.error('Failed to load genres:', error);
      throw error;
    }
  })();

  try {
    const result = await genreFetchPromise;
    return result;
  } finally {
    genreFetchPromise = null;
  }
}

/**
 * Fetches subgenres for a specific genre
 * @param {string} genreTitle - The title of the parent genre
 * @returns {Promise<Array>} Array of subgenre objects with 10+ albums
 */
async function getSubgenresUnlocked(genreTitle) {
  if (!browseService) {
    throw new Error('Not connected to a Roon Core');
  }

  try {
    // Navigate to genres section
    await browseAsync({ hierarchy: 'browse', pop_all: true });
    const root = await loadAsync({
      hierarchy: 'browse',
      offset: 0,
      count: BROWSE_COUNT_LARGE,
    });

    const genresNode = findItemCaseInsensitive(root.items, 'Genres');
    if (!genresNode?.item_key) {
      throw new Error('Could not locate Genres in this core.');
    }

    await browseAsync({ hierarchy: 'browse', item_key: genresNode.item_key });

    // Find the specific genre
    let genreItem = null;
    let offset = 0;
    let iterations = 0;
    const targetGenreLower = genreTitle.toLowerCase();

    while (!genreItem && iterations < MAX_PAGINATION_ITERATIONS) {
      const page = await loadAsync({
        hierarchy: 'browse',
        item_key: genresNode.item_key,
        offset,
        count: BROWSE_PAGE_SIZE,
      });

      const items = page.items || [];
      if (!items.length) break;

      genreItem = items.find(
        item => (item.title || '').trim().toLowerCase() === targetGenreLower
      );

      offset += items.length;
      iterations++;
    }

    if (iterations >= MAX_PAGINATION_ITERATIONS && !genreItem) {
      console.warn(
        '[getSubgenres] Pagination limit reached while searching for genre'
      );
    }

    if (!genreItem?.item_key) {
      throw new Error(`Genre '${genreTitle}' not found.`);
    }

    // Browse into the genre to get subgenres
    await browseAsync({ hierarchy: 'browse', item_key: genreItem.item_key });
    const genrePage = await loadAsync({
      hierarchy: 'browse',
      offset: 0,
      count: BROWSE_COUNT_LARGE,
    });

    const subGenres = [];
    const items = genrePage.items || [];

    for (const item of items) {
      if (item.title && item.subtitle && item.subtitle.includes('Albums')) {
        // Extract album count
        const albumCountMatch = item.subtitle.match(/(\d+)\s+Albums?/);
        const albumCount = albumCountMatch
          ? parseInt(albumCountMatch[1], 10)
          : 0;

        // Only include subgenres with minimum album count
        if (albumCount >= SUBGENRE_MIN_ALBUMS) {
          subGenres.push({
            title: item.title,
            albumCount,
            parentGenre: genreTitle,
            item_key: item.item_key,
          });
        }
      }
    }

    // Sort by album count descending
    subGenres.sort((a, b) => b.albumCount - a.albumCount);

    return subGenres;
  } catch (error) {
    console.error(`Failed to get subgenres for ${genreTitle}:`, error);
    throw error;
  }
}

// ==================== RANDOM ALBUM SELECTION ====================

/**
 * Picks and plays a random album based on genre filters
 * @param {Array} genreFilters - Array of genre names to filter by
 * @returns {Promise<Object>} Result object with album info
 */
async function pickRandomAlbumAndPlayUnlocked(genreFilters = []) {
  if (!browseService || !transportService) {
    throw new Error('Not connected to a Roon Core.');
  }

  // Ensure we have a valid output zone
  const zoneId = await ensureValidZone();

  // Navigate to the appropriate album list
  const targetKey = await navigateToAlbumList(genreFilters);

  // Pick a random album
  const selectedAlbum = await selectRandomAlbum(targetKey);

  // Play the selected album
  await playAlbum(selectedAlbum, zoneId);

  return {
    album: selectedAlbum.title,
    artist: selectedAlbum.subtitle,
    image_key: selectedAlbum.image_key,
  };
}

/**
 * Ensures we have a valid zone selected
 * @returns {Promise<string>} Zone ID
 */
async function ensureValidZone() {
  let zoneId = getSelectedZoneId();

  if (!zoneId || !zonesCache.some(z => z.id === zoneId)) {
    zoneId = zonesCache[0]?.id || null;
    if (zoneId) {
      store.set('lastZoneId', zoneId);
    }
  }

  if (!zoneId) {
    throw new Error('No output zones available.');
  }

  return zoneId;
}

/**
 * Navigates to the appropriate album list based on genre filters
 * @param {Array} genreFilters - Genre filter array
 * @returns {Promise<string>} Item key for the album list
 */
async function navigateToAlbumList(genreFilters) {
  await browseAsync({ hierarchy: 'browse', pop_all: true });
  const root = await loadAsync({
    hierarchy: 'browse',
    offset: 0,
    count: BROWSE_COUNT_LARGE,
  });

  if (Array.isArray(genreFilters) && genreFilters.length > 0) {
    return await navigateToGenreAlbums(root, genreFilters);
  } else {
    return await navigateToLibraryAlbums(root);
  }
}

/**
 * Navigates to albums for a specific genre or subgenre
 * @param {Object} root - Root browse result
 * @param {Array} genreFilters - Genre filters
 * @returns {Promise<string>} Genre albums item key
 */
async function navigateToGenreAlbums(root, genreFilters) {
  // Weighted random selection based on album counts
  const totalAlbums = genreFilters.reduce(
    (sum, genre) => sum + genre.albumCount,
    0
  );
  const randomValue = Math.random() * totalAlbums;

  let cumulativeWeight = 0;
  let targetGenre = genreFilters[0]; // fallback

  for (const genre of genreFilters) {
    cumulativeWeight += genre.albumCount;
    if (randomValue <= cumulativeWeight) {
      targetGenre = genre;
      break;
    }
  }

  // If this is a subgenre, navigate to it dynamically
  if (targetGenre.isSubgenre && targetGenre.parentGenre) {
    // Navigate to the parent genre first
    const genresNode = findItemCaseInsensitive(root.items, 'Genres');
    if (!genresNode?.item_key) {
      throw new Error('Could not locate Genres in this core.');
    }

    await browseAsync({ hierarchy: 'browse', item_key: genresNode.item_key });

    // Find the parent genre
    const parentGenreLower = targetGenre.parentGenre.toLowerCase();
    let parentGenreItem = null;
    let offset = 0;
    let iterations = 0;

    while (!parentGenreItem && iterations < MAX_PAGINATION_ITERATIONS) {
      const page = await loadAsync({
        hierarchy: 'browse',
        item_key: genresNode.item_key,
        offset,
        count: BROWSE_PAGE_SIZE,
      });

      const items = page.items || [];
      if (!items.length) break;

      parentGenreItem = items.find(
        item => (item.title || '').trim().toLowerCase() === parentGenreLower
      );

      offset += items.length;
      iterations++;
    }

    if (iterations >= MAX_PAGINATION_ITERATIONS && !parentGenreItem) {
      console.warn(
        '[navigateToGenreAlbums] Pagination limit reached while searching for parent genre'
      );
    }

    if (!parentGenreItem?.item_key) {
      throw new Error(`Parent genre '${targetGenre.parentGenre}' not found.`);
    }

    // Browse into the parent genre
    await browseAsync({
      hierarchy: 'browse',
      item_key: parentGenreItem.item_key,
    });
    const parentPage = await loadAsync({
      hierarchy: 'browse',
      offset: 0,
      count: BROWSE_COUNT_LARGE,
    });

    // Find the subgenre
    const subgenreTitle = targetGenre.title.toLowerCase();
    const subgenreItem = (parentPage.items || []).find(
      item =>
        (item.title || '').toLowerCase() === subgenreTitle &&
        item.subtitle &&
        item.subtitle.includes('Albums')
    );

    if (!subgenreItem?.item_key) {
      throw new Error(
        `Subgenre '${targetGenre.title}' not found in '${targetGenre.parentGenre}'.`
      );
    }

    // Browse into the subgenre
    await browseAsync({ hierarchy: 'browse', item_key: subgenreItem.item_key });
    const subgenrePage = await loadAsync({
      hierarchy: 'browse',
      offset: 0,
      count: BROWSE_COUNT_LARGE,
    });

    // Look for Albums section within the subgenre
    const albumsNode =
      findItemCaseInsensitive(subgenrePage.items, 'Albums') ||
      findItemCaseInsensitive(subgenrePage.items, 'All Albums') ||
      findItemCaseInsensitive(subgenrePage.items, 'Library Albums');

    if (albumsNode?.item_key) {
      await browseAsync({ hierarchy: 'browse', item_key: albumsNode.item_key });
      return albumsNode.item_key;
    } else {
      return subgenreItem.item_key;
    }
  }

  // Handle top-level genres (existing logic)
  const genresNode = findItemCaseInsensitive(root.items, 'Genres');
  if (!genresNode?.item_key) {
    throw new Error('Could not locate Genres in this core.');
  }

  await browseAsync({ hierarchy: 'browse', item_key: genresNode.item_key });

  const targetGenreLower = targetGenre.title.toLowerCase();

  let genreItem = null;
  let offset = 0;
  let iterations = 0;

  while (!genreItem && iterations < MAX_PAGINATION_ITERATIONS) {
    const page = await loadAsync({
      hierarchy: 'browse',
      item_key: genresNode.item_key,
      offset,
      count: BROWSE_PAGE_SIZE,
    });

    const items = page.items || [];
    if (!items.length) break;

    genreItem =
      items.find(
        item => (item.title || '').trim().toLowerCase() === targetGenreLower
      ) ||
      items.find(item =>
        (item.title || '').toLowerCase().includes(targetGenreLower)
      );

    offset += items.length;
    iterations++;
  }

  if (iterations >= MAX_PAGINATION_ITERATIONS && !genreItem) {
    console.warn(
      '[navigateToGenreAlbums] Pagination limit reached while searching for top-level genre'
    );
  }

  if (!genreItem?.item_key) {
    throw new Error(`Genre '${targetGenre.title}' not found.`);
  }

  await browseAsync({ hierarchy: 'browse', item_key: genreItem.item_key });
  const genrePage = await loadAsync({
    hierarchy: 'browse',
    offset: 0,
    count: BROWSE_COUNT_LARGE,
  });

  // Look for Albums section within the genre
  const albumsNode =
    findItemCaseInsensitive(genrePage.items, 'Albums') ||
    findItemCaseInsensitive(genrePage.items, 'All Albums') ||
    findItemCaseInsensitive(genrePage.items, 'Library Albums');

  if (albumsNode?.item_key) {
    await browseAsync({ hierarchy: 'browse', item_key: albumsNode.item_key });
    return albumsNode.item_key;
  } else {
    return genreItem.item_key;
  }
}

/**
 * Navigates to the main library albums list
 * @param {Object} root - Root browse result
 * @returns {Promise<string>} Library albums item key
 */
async function navigateToLibraryAlbums(root) {
  const library = findItemCaseInsensitive(root.items, 'Library');
  if (!library?.item_key) {
    throw new Error("No 'Library' found at root");
  }

  await browseAsync({ hierarchy: 'browse', item_key: library.item_key });
  const libraryPage = await loadAsync({
    hierarchy: 'browse',
    offset: 0,
    count: BROWSE_COUNT_LARGE,
  });

  const albums = findItemCaseInsensitive(libraryPage.items, 'Albums');
  if (!albums?.item_key) {
    throw new Error("No 'Albums' found under Library");
  }

  await browseAsync({ hierarchy: 'browse', item_key: albums.item_key });
  return albums.item_key;
}

/**
 * Selects a random album from the current list, avoiding recently played
 * @param {string} targetKey - Item key for the album list
 * @returns {Promise<Object>} Selected album object
 */
async function selectRandomAlbum(targetKey) {
  const header = await browseAsync({ hierarchy: 'browse' });
  const totalAlbums = header?.list?.count ?? 0;

  if (totalAlbums === 0) {
    throw new Error('Album list is empty.');
  }

  // Get excluded artists from filters
  const filters = getFilters();
  const excludedArtists = filters?.excludedArtists || [];

  // Helper function to check if artist is excluded
  const isArtistExcluded = artistName => {
    if (!artistName || excludedArtists.length === 0) return false;

    // Extract primary artist from collaborations ("Artist1 / Artist2")
    const primaryArtist = artistName.includes(' / ')
      ? artistName.split(' / ')[0].trim()
      : artistName;

    const artistLower = primaryArtist.toLowerCase().trim();
    return excludedArtists.some(
      excluded => excluded.toLowerCase().trim() === artistLower
    );
  };

  let selectedAlbum = null;
  const maxAttempts =
    Math.min(totalAlbums, MAX_RANDOM_ATTEMPTS) + playedThisSession.size;

  // Try to find an unplayed album (NOT from excluded artists)
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const randomIndex = Math.floor(Math.random() * totalAlbums);
    const albumPage = await loadAsync({
      hierarchy: 'browse',
      item_key: targetKey,
      offset: randomIndex,
      count: 1,
    });

    const candidate = albumPage.items?.[0];
    if (candidate) {
      const albumKey = createAlbumKey(candidate.title, candidate.subtitle);
      const artistExcluded = isArtistExcluded(candidate.subtitle);

      // Accept candidate if: not played this session AND not excluded artist
      if (!playedThisSession.has(albumKey) && !artistExcluded) {
        selectedAlbum = candidate;
        break;
      }
    }
  }

  // If no unplayed album found, clear history and try harder
  if (!selectedAlbum) {
    playedThisSession.clear();

    // Try harder to find non-excluded album
    let fallbackAttempts = 0;
    while (!selectedAlbum && fallbackAttempts < MAX_RANDOM_ATTEMPTS) {
      const randomIndex = Math.floor(Math.random() * totalAlbums);
      const albumPage = await loadAsync({
        hierarchy: 'browse',
        item_key: targetKey,
        offset: randomIndex,
        count: 1,
      });

      const candidate = albumPage.items?.[0];
      if (candidate) {
        const artistExcluded = isArtistExcluded(candidate.subtitle);
        if (!artistExcluded) {
          selectedAlbum = candidate;
          break;
        }
      }
      fallbackAttempts++;
    }

    // Final fallback: if ALL artists are excluded, throw helpful error
    if (!selectedAlbum) {
      if (excludedArtists.length > 0) {
        throw new Error(
          'No albums available. All albums in this selection are from excluded artists. Try removing some artist exclusions in settings.'
        );
      } else {
        throw new Error('Could not find an album after resetting session.');
      }
    }
  }

  // Mark as played
  const albumKey = createAlbumKey(selectedAlbum.title, selectedAlbum.subtitle);
  playedThisSession.add(albumKey);

  // Enforce session history size limit to prevent unbounded memory growth
  if (playedThisSession.size > MAX_SESSION_HISTORY) {
    const toRemove = playedThisSession.size - MAX_SESSION_HISTORY;
    const iterator = playedThisSession.values();
    for (let i = 0; i < toRemove; i++) {
      playedThisSession.delete(iterator.next().value);
    }
  }

  return selectedAlbum;
}

/**
 * Plays the selected album
 * @param {Object} album - Album object to play
 * @param {string} zoneId - Target zone ID
 */
async function playAlbum(album, zoneId) {
  await browseAsync({ hierarchy: 'browse', item_key: album.item_key });
  const albumPage = await loadAsync({
    hierarchy: 'browse',
    offset: 0,
    count: BROWSE_COUNT_MEDIUM,
  });

  // Try to get album art
  let artKey = album?.image_key || albumPage?.list?.image_key || null;
  if (!artKey) {
    const itemWithArt = (albumPage?.items || []).find(item => item?.image_key);
    if (itemWithArt) artKey = itemWithArt.image_key;
  }
  if (artKey && !album.image_key) album.image_key = artKey;

  // Look for "Play Album" action
  const playAlbumAction = (albumPage.items || []).find(
    item => item.title === 'Play Album' && item.hint === 'action_list'
  );

  if (playAlbumAction?.item_key) {
    await browseAsync({
      hierarchy: 'browse',
      item_key: playAlbumAction.item_key,
      zone_or_output_id: zoneId,
    });

    const actions = await loadAsync({
      hierarchy: 'browse',
      offset: 0,
      count: 20,
    });
    const playNowAction =
      (actions.items || []).find(item =>
        /play\s*now/i.test(item.title || '')
      ) || (actions.items || [])[0];

    if (!playNowAction?.item_key) {
      throw new Error('No playable action found');
    }

    await browseAsync({
      hierarchy: 'browse',
      item_key: playNowAction.item_key,
      zone_or_output_id: zoneId,
    });
  } else {
    // Fallback to play_from_here
    await new Promise((resolve, reject) => {
      transportService.play_from_here({ zone_or_output_id: zoneId }, error => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
}

// ==================== SPECIFIC ALBUM PLAYBACK ====================

/**
 * Plays a specific album by name and artist
 * @param {string} albumName - Album title
 * @param {string} artistName - Artist name
 * @returns {Promise<Object>} Success result
 */
async function playAlbumByNameUnlocked(albumName, artistName) {
  if (!browseService || !transportService) {
    throw new Error('Not connected to a Roon Core.');
  }

  const zoneId = await ensureValidZone();

  // Navigate to main albums list
  await browseAsync({ hierarchy: 'browse', pop_all: true });
  const root = await loadAsync({
    hierarchy: 'browse',
    offset: 0,
    count: BROWSE_COUNT_LARGE,
  });

  const library = findItemCaseInsensitive(root.items, 'Library');
  if (!library?.item_key) {
    throw new Error("Could not find 'Library' in Roon's root.");
  }

  await browseAsync({ hierarchy: 'browse', item_key: library.item_key });
  const libraryPage = await loadAsync({
    hierarchy: 'browse',
    offset: 0,
    count: BROWSE_COUNT_LARGE,
  });

  const albums = findItemCaseInsensitive(libraryPage.items, 'Albums');
  if (!albums?.item_key) {
    throw new Error("Could not find 'Albums' in the Library.");
  }

  await browseAsync({ hierarchy: 'browse', item_key: albums.item_key });

  // Search for the specific album
  const albumNameLower = albumName.toLowerCase();
  const artistNameLower = artistName.toLowerCase();
  let albumItem = null;
  let offset = 0;
  let iterations = 0;

  while (!albumItem && iterations < MAX_PAGINATION_ITERATIONS) {
    const page = await loadAsync({
      hierarchy: 'browse',
      item_key: albums.item_key,
      offset,
      count: BROWSE_PAGE_SIZE,
    });

    const items = page.items || [];
    if (!items.length) break;

    albumItem = items.find(
      item =>
        (item.title || '').toLowerCase() === albumNameLower &&
        (item.subtitle || '').toLowerCase() === artistNameLower
    );

    offset += items.length;
    iterations++;
  }

  if (iterations >= MAX_PAGINATION_ITERATIONS && !albumItem) {
    console.warn(
      '[playAlbumByName] Pagination limit reached while searching for album'
    );
  }

  if (!albumItem?.item_key) {
    throw new Error(
      `Album '${albumName}' by '${artistName}' not found in the library.`
    );
  }

  // Play the found album
  await playAlbum(albumItem, zoneId);

  return { success: true };
}

/**
 * Internal function that performs the actual artist album selection and playback
 * Called by the queue processor
 * @param {string} artistName - Artist name
 * @param {string} currentAlbumName - Current album to exclude
 * @returns {Promise<Object>} Result with album info
 */
async function performArtistAlbumSelectionUnlocked(
  artistName,
  currentAlbumName
) {
  if (!browseService || !transportService) {
    throw new Error('Not connected to a Roon Core.');
  }

  const zoneId = await ensureValidZone();

  // Initialize session tracking for this artist if needed
  if (!artistSessionHistory.has(artistName)) {
    artistSessionHistory.set(artistName, new Set());
  }
  const playedByArtist = artistSessionHistory.get(artistName);

  // Always exclude the current album from being picked again this session
  // (This represents the album we're trying to get away from)
  playedByArtist.add(currentAlbumName);

  // Navigate to artists list
  await browseAsync({ hierarchy: 'browse', pop_all: true });
  const root = await loadAsync({
    hierarchy: 'browse',
    offset: 0,
    count: BROWSE_COUNT_LARGE,
  });

  const library = findItemCaseInsensitive(root.items, 'Library');
  await browseAsync({ hierarchy: 'browse', item_key: library.item_key });

  const libraryPage = await loadAsync({
    hierarchy: 'browse',
    offset: 0,
    count: BROWSE_COUNT_LARGE,
  });
  const artists = findItemCaseInsensitive(libraryPage.items, 'Artists');
  await browseAsync({ hierarchy: 'browse', item_key: artists.item_key });

  // Find the specific artist
  let artistItem = null;
  let offset = 0;
  let iterations = 0;
  const artistNameLower = artistName.toLowerCase();

  while (!artistItem && iterations < MAX_PAGINATION_ITERATIONS) {
    const page = await loadAsync({
      hierarchy: 'browse',
      item_key: artists.item_key,
      offset,
      count: BROWSE_PAGE_SIZE,
    });

    if (!page.items || page.items.length === 0) break;

    artistItem = page.items.find(
      item => (item.title || '').toLowerCase() === artistNameLower
    );

    offset += page.items.length;
    iterations++;
  }

  if (iterations >= MAX_PAGINATION_ITERATIONS && !artistItem) {
    console.warn(
      '[performArtistAlbumSelection] Pagination limit reached while searching for artist'
    );
  }

  if (!artistItem?.item_key) {
    throw new Error(`Artist '${artistName}' not found.`);
  }

  // Get artist's albums
  await browseAsync({ hierarchy: 'browse', item_key: artistItem.item_key });
  const artistPage = await loadAsync({
    hierarchy: 'browse',
    offset: 0,
    count: BROWSE_COUNT_LARGE,
  });

  const allAlbums = (artistPage.items || []).filter(
    item => item.hint === 'list' && item.subtitle === artistName
  );

  // Filter out albums we've played this session (including the starting album)
  let availableAlbums = allAlbums.filter(
    album => !playedByArtist.has(album.title)
  );

  // If no unplayed albums available, clear this artist's history and try again
  if (availableAlbums.length === 0) {
    playedByArtist.clear();

    // Try again with cleared history
    availableAlbums = allAlbums.filter(
      album => album.title !== currentAlbumName
    );

    if (availableAlbums.length === 0) {
      throw new Error(
        `Not enough albums to pick a new one for '${artistName}'.`
      );
    }
  }

  // Pick and play random album
  const selectedAlbum =
    availableAlbums[Math.floor(Math.random() * availableAlbums.length)];

  // Mark this album as played for this artist
  playedByArtist.add(selectedAlbum.title);

  await playAlbum(selectedAlbum, zoneId);

  return {
    album: selectedAlbum.title,
    artist: selectedAlbum.subtitle,
    image_key: selectedAlbum.image_key,
  };
}

/**
 * Processes the artist operation queue sequentially
 * Ensures only one artist operation runs at a time
 */
async function processArtistQueue() {
  // Already processing or empty queue
  if (isProcessingArtistQueue || artistOperationQueue.length === 0) {
    return;
  }

  isProcessingArtistQueue = true;

  while (artistOperationQueue.length > 0) {
    const { artistName, currentAlbumName, zoneId, resolve, reject } =
      artistOperationQueue.shift();

    console.log(
      `[Queue] Processing artist request: ${artistName} (${artistOperationQueue.length} remaining in queue)`
    );

    try {
      const result = await runWithZone(zoneId, () =>
        performArtistAlbumSelection(artistName, currentAlbumName)
      );
      resolve(result);
    } catch (error) {
      console.error(
        `[Queue] Artist operation failed for ${artistName}:`,
        error
      );
      reject(error);
    }
  }

  isProcessingArtistQueue = false;
  console.log('[Queue] All artist operations completed');
}

/**
 * Plays a random album by a specific artist (excluding current album)
 * Queues concurrent requests instead of silently dropping them
 * @param {string} artistName - Artist name
 * @param {string} currentAlbumName - Current album to exclude
 * @returns {Promise<Object>} Result with album info
 */
export async function playRandomAlbumByArtist(artistName, currentAlbumName) {
  // Check queue size to prevent overflow from repeated clicks
  if (artistOperationQueue.length >= MAX_ARTIST_QUEUE_SIZE) {
    console.warn(
      `[Queue] Artist operation queue full (${MAX_ARTIST_QUEUE_SIZE} items). Rejecting new request for ${artistName}`
    );
    return {
      ignored: true,
      reason: 'queue_full',
      queueSize: artistOperationQueue.length,
    };
  }

  // Add request to queue and return a promise
  return new Promise((resolve, reject) => {
    artistOperationQueue.push({
      artistName,
      currentAlbumName,
      // Queued work runs later; remember which zone (device) asked for it
      zoneId: getRequestZoneId(),
      resolve,
      reject,
    });

    console.log(
      `[Queue] Added artist request to queue: ${artistName} (queue size: ${artistOperationQueue.length})`
    );

    // Start processing the queue
    processArtistQueue();
  });
}

// ==================== IMAGE HANDLING ====================

/**
 * Normalizes image request options, applying defaults
 * @param {Object} options - { scale, width, height, format }
 * @returns {Object} Complete Roon image options
 */
function normalizeImageOptions(options = {}) {
  return {
    scale: options.scale || 'fit',
    width: options.width || DEFAULT_IMAGE_SIZE,
    height: options.height || DEFAULT_IMAGE_SIZE,
    format: options.format || 'image/jpeg',
  };
}

/**
 * Gets raw image bytes from Roon, using the LRU cache.
 * Cache entries are keyed by image key AND size/format, so different
 * renditions of the same image never collide.
 * @param {string} imageKey - Roon image key
 * @param {Object} options - Image options { scale, width, height, format }
 * @returns {Promise<{contentType: string, body: Buffer}|null>} Image or null
 */
export function getImageBytes(imageKey, options = {}) {
  if (!core || !imageKey) return Promise.resolve(null);

  const imageOptions = normalizeImageOptions(options);
  const cacheKey = [
    imageKey,
    imageOptions.scale,
    imageOptions.width,
    imageOptions.height,
    imageOptions.format,
  ].join('|');

  const cached = imageCache.get(cacheKey);
  if (cached) return Promise.resolve(cached);

  return new Promise(resolve => {
    const imageService = core.services.RoonApiImage;
    if (!imageService) return resolve(null);

    imageService.get_image(
      imageKey,
      imageOptions,
      (error, contentType, body) => {
        if (error || !body) return resolve(null);

        const image = { contentType, body: Buffer.from(body) };
        imageCache.set(cacheKey, image);
        resolve(image);
      }
    );
  });
}

/**
 * Gets an image as a data URL (used by the Electron renderer over IPC)
 * @param {string} imageKey - Roon image key
 * @param {Object} options - Image options { scale, width, height, format }
 * @returns {Promise<string|null>} Data URL or null
 */
export async function getImageDataUrl(imageKey, options = {}) {
  const image = await getImageBytes(imageKey, options);
  if (!image) return null;
  return `data:${image.contentType};base64,${image.body.toString('base64')}`;
}

// ==================== SERIALIZED BROWSE WORKFLOWS ====================
// Each workflow navigates the shared Roon browse cursor, so only one runs at
// a time. Nested calls (switchProfile → listProfiles) do not queue.

/** Lists Roon profiles (see listProfilesUnlocked) */
export function listProfiles() {
  return withBrowseLock(() => listProfilesUnlocked());
}

/** Switches Roon profile (see switchProfileUnlocked) */
export function switchProfile(profileName) {
  return withBrowseLock(() => switchProfileUnlocked(profileName));
}

/** Lists library genres (see listGenresUnlocked) */
export function listGenres() {
  return withBrowseLock(() => listGenresUnlocked());
}

/** Lists subgenres of a genre (see getSubgenresUnlocked) */
export function getSubgenres(genreTitle) {
  return withBrowseLock(() => getSubgenresUnlocked(genreTitle));
}

/** Picks and plays a random album (see pickRandomAlbumAndPlayUnlocked) */
export function pickRandomAlbumAndPlay(genreFilters = []) {
  return withBrowseLock(() => pickRandomAlbumAndPlayUnlocked(genreFilters));
}

/** Plays an album by title and artist (see playAlbumByNameUnlocked) */
export function playAlbumByName(albumName, artistName) {
  return withBrowseLock(() => playAlbumByNameUnlocked(albumName, artistName));
}

/** Picks another album by an artist (see performArtistAlbumSelectionUnlocked) */
function performArtistAlbumSelection(artistName, currentAlbumName) {
  return withBrowseLock(() =>
    performArtistAlbumSelectionUnlocked(artistName, currentAlbumName)
  );
}

// ==================== SESSION MANAGEMENT ====================

/**
 * Clears the session play history
 * @returns {boolean} Success indicator
 */
export function clearSessionHistory() {
  playedThisSession.clear();
  return true;
}

// ==================== TRANSPORT CONTROLS ====================

/**
 * Seeks to a specific position in the currently playing track
 * @param {string} zoneId - Zone identifier
 * @param {number} seconds - Target position in seconds (absolute)
 * @returns {Promise<void>}
 */
export function seekToPosition(zoneId, seconds) {
  return new Promise((resolve, reject) => {
    if (!transportService) {
      return reject(new Error('Transport service not available'));
    }

    const zone = zonesRaw.find(z => z.zone_id === zoneId);
    if (!zone) {
      return reject(new Error('Zone not found'));
    }

    // Check if seeking is allowed for this zone
    if (!zone.is_seek_allowed) {
      return reject(new Error('Seeking is not allowed for this zone'));
    }

    transportService.seek(zone, 'absolute', seconds, error => {
      if (error) {
        console.error('Seek failed:', error);
        reject(error);
      } else {
        console.log(`Seeked to ${seconds}s in zone ${zoneId}`);
        resolve();
      }
    });
  });
}

// ==================== STORE INTEGRATION ====================

/**
 * Gets current filter settings from store
 * @returns {Object} Filter settings
 */
export function getFilters() {
  return store.get('filters');
}

/**
 * Updates filter settings in store
 * @param {Object} filters - New filter settings
 * @returns {Object} Updated filters
 */
export function setFilters(filters) {
  const current = getFilters();
  let nextGenres;
  let nextExcludedArtists;

  // Handle genres
  if (Array.isArray(filters?.genres)) {
    nextGenres = filters.genres.map(s => String(s).trim()).filter(Boolean);
  } else if (
    filters &&
    Object.prototype.hasOwnProperty.call(filters, 'genres')
  ) {
    nextGenres = [];
  } else {
    nextGenres = Array.isArray(current?.genres) ? current.genres : [];
  }

  // Handle excludedArtists
  if (Array.isArray(filters?.excludedArtists)) {
    nextExcludedArtists = filters.excludedArtists
      .map(s => String(s).trim())
      .filter(Boolean);
  } else if (
    filters &&
    Object.prototype.hasOwnProperty.call(filters, 'excludedArtists')
  ) {
    nextExcludedArtists = [];
  } else {
    nextExcludedArtists = Array.isArray(current?.excludedArtists)
      ? current.excludedArtists
      : [];
  }

  const updatedFilters = {
    genres: nextGenres,
    excludedArtists: nextExcludedArtists,
  };
  store.set('filters', updatedFilters);
  emitEvent({ type: 'filters', filters: updatedFilters });

  return updatedFilters;
}

/**
 * Returns the zone the current caller controls: the request's own zone
 * (web clients each send theirs) if it still exists, otherwise the saved
 * lastZoneId (Electron, or a browser that hasn't picked a zone yet)
 * @returns {string|null} Zone ID
 */
export function getSelectedZoneId() {
  const requestZoneId = getRequestZoneId();
  if (
    requestZoneId &&
    (zonesCache.length === 0 || zonesCache.some(z => z.id === requestZoneId))
  ) {
    return requestZoneId;
  }
  return store.get('lastZoneId') || null;
}

/**
 * Saves the last selected zone (the default for clients without their own)
 * @param {string|null} zoneId - Zone ID to store
 */
export function setLastZone(zoneId) {
  store.set('lastZoneId', zoneId || null);
}

// ==================== PUBLIC API GETTERS ====================

/**
 * Gets the current Roon core instance
 * @returns {Object|null} Core instance or null
 */
export function getCore() {
  return core;
}

/**
 * Gets the transport service instance
 * @returns {Object|null} Transport service or null
 */
export function getTransport() {
  return transportService;
}

/**
 * Gets the cached zones list for UI
 * @returns {Array} Simplified zones array
 */
export function getZonesCache() {
  return zonesCache;
}

/**
 * Gets the raw zones data from Roon
 * @returns {Array} Raw zones array
 */
export function getRawZones() {
  return zonesRaw;
}

// ==================== CONNECTION SETTINGS ====================

/**
 * Gets current connection settings
 * @returns {Object} Connection settings { mode, host, port }
 */
export function getConnectionSettings() {
  return (
    store.get('connectionSettings') || { mode: 'auto', host: null, port: 9330 }
  );
}

/**
 * Updates connection settings and reconnects if needed
 * @param {Object} settings - New connection settings { mode, host, port }
 * @returns {Object} Updated settings
 */
export function setConnectionSettings(settings) {
  const currentSettings = getConnectionSettings();

  const newSettings = {
    mode: settings.mode || currentSettings.mode || 'auto',
    host: settings.host !== undefined ? settings.host : currentSettings.host,
    port:
      settings.port !== undefined
        ? settings.port
        : currentSettings.port || 9330,
  };

  // Validate settings
  if (newSettings.mode === 'manual' && !newSettings.host) {
    throw new Error('Host is required for manual connection mode');
  }

  if (newSettings.port && (newSettings.port < 1 || newSettings.port > 65535)) {
    throw new Error('Port must be between 1 and 65535');
  }

  store.set('connectionSettings', newSettings);
  console.log('[Connection Settings] Updated:', newSettings);

  return newSettings;
}

/**
 * Tests a connection to a Roon Core by establishing a WebSocket connection
 * This tests basic network connectivity without requiring full Roon pairing
 * @param {string} host - IP address or hostname to test
 * @param {number} port - Port number to test
 * @returns {Promise<Object>} Result with success status
 */
export function testConnection(host, port = 9330) {
  return new Promise((resolve, reject) => {
    if (!host) {
      return reject(new Error('Host is required'));
    }

    if (port < 1 || port > 65535) {
      return reject(new Error('Port must be between 1 and 65535'));
    }

    console.log(`[Test Connection] Testing connection to ${host}:${port}`);

    // Use WebSocket directly to test connectivity
    // This avoids conflicts with the main Roon connection
    const wsUrl = `ws://${host}:${port}/api`;

    let ws = null;
    let timeoutId = null;
    let resolved = false;

    const cleanup = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (ws) {
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
        ws = null;
      }
    };

    // Set a timeout
    timeoutId = setTimeout(() => {
      if (resolved) return;
      resolved = true;
      cleanup();
      reject(
        new Error(
          'Connection timeout - unable to reach Roon Core. Check the IP address and port.'
        )
      );
    }, 10000);

    try {
      ws = new WebSocket(wsUrl);

      ws.on('open', () => {
        if (resolved) return;
        resolved = true;

        console.log(`[Test Connection] WebSocket connected to ${host}:${port}`);
        cleanup();

        resolve({
          success: true,
          coreName: 'Roon Core', // We don't get the name without full pairing
          host,
          port,
          message: 'Connection successful! The Roon Core is reachable.',
        });
      });

      ws.on('error', err => {
        if (resolved) return;
        resolved = true;

        console.error('[Test Connection] WebSocket error:', err.message);
        cleanup();

        // Provide helpful error messages based on error type
        let message = `Connection failed to ${host}:${port}.`;
        if (err.code === 'ECONNREFUSED') {
          message +=
            ' Connection refused - make sure Roon Core is running and the port is correct.';
        } else if (err.code === 'ETIMEDOUT' || err.code === 'EHOSTUNREACH') {
          message +=
            ' Host unreachable - check the IP address and network connectivity.';
        } else if (err.code === 'ENOTFOUND') {
          message += ' Host not found - check the IP address or hostname.';
        } else {
          message += ` Error: ${err.message}`;
        }

        reject(new Error(message));
      });

      ws.on('close', () => {
        // Connection closed - this is fine if we already resolved
        if (!resolved) {
          console.log('[Test Connection] Connection closed unexpectedly');
        }
      });
    } catch (error) {
      if (resolved) return;
      resolved = true;
      cleanup();
      reject(new Error(`Failed to connect: ${error.message}`));
    }
  });
}

/**
 * Reconnects to Roon using current settings
 * Useful for manually triggering reconnection after changing settings
 */
export function reconnect() {
  console.log('[Connection] Manual reconnection requested');

  // Clean up existing connections
  cleanupManualConnection();
  stopDiscovery();

  // Clear core state
  if (core) {
    handleCoreUnpaired();
  }

  // Reconnect
  connectToRoon();
}

/**
 * Switches connection mode and reconnects
 * @param {string} mode - 'auto' or 'manual'
 * @param {string} [host] - Required if mode is 'manual'
 * @param {number} [port] - Optional, defaults to 9330
 * @returns {Object} Updated settings
 */
export function switchConnectionMode(mode, host = null, port = 9330) {
  if (mode !== 'auto' && mode !== 'manual') {
    throw new Error("Mode must be 'auto' or 'manual'");
  }

  if (mode === 'manual' && !host) {
    throw new Error('Host is required for manual mode');
  }

  const settings = setConnectionSettings({ mode, host, port });
  reconnect();

  return settings;
}

// ==================== INITIALIZATION ====================

/**
 * Initializes the Roon service with required dependencies
 * @param {Object} storeInstance - Persistent store with get/set
 * @param {Object} runtimeAdapter - Required capabilities:
 *   dataDirectory {string}, appVersion {string},
 *   safeStorage {Object} (Electron-compatible; isEncryptionAvailable() may return false),
 *   emit {Function} (payload => void) sends events to connected UIs,
 *   extensionIdentity {Object} (optional) overrides extension_id/display_name
 */
export function initialize(storeInstance, runtimeAdapter) {
  runtime = runtimeAdapter;
  ROON_DATA_DIR = runtime.dataDirectory;
  ROON_CONFIG_PATH = path.join(ROON_DATA_DIR, 'config.json');
  safeStorage = runtime.safeStorage;

  store = storeInstance;
  connectToRoon();
}
