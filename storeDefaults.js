/**
 * Default persistent settings, shared by the Electron app (electron-store)
 * and the web server (conf). Both store them in <dataDir>/config.json.
 */

/**
 * Creates a fresh copy of the store defaults
 * @returns {Object} Default settings
 */
export function createStoreDefaults() {
  return {
    token: null, // Roon authentication token
    lastZoneId: null, // Last selected output zone
    filters: {
      genres: [], // Genre filter settings
      excludedArtists: [], // Artists to exclude from random selection
    },
    activityData: {
      // Activity persistence data structure
      activity: [],
      activityMeta: {
        version: 1,
        lastCleanup: Date.now(),
      },
    },
    // Connection settings for manual Roon Core configuration
    connectionSettings: {
      mode: 'auto', // 'auto' for discovery, 'manual' for direct connection
      host: null, // IP address or hostname for manual connection
      port: 9330, // Default Roon Core port
    },
  };
}
