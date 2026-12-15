#!/usr/bin/env node
/**
 * Roon Random Album - web server entry point
 *
 * Runs the same Roon service and handlers as the Electron app, but serves the
 * UI to any browser on the network.
 *
 * Environment:
 *   PORT        HTTP port (default 3000)
 *   HOST        Bind address (default 0.0.0.0, all interfaces)
 *   DATA_DIR    Where config.json and the Roon pairing token live (default ./data)
 *   ROON_HOST   Roon Core IP/hostname. When set, connects directly instead of
 *               using auto-discovery (needed in Docker on macOS/Windows)
 *   ROON_PORT   Roon Core port (default 9330)
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import Conf from 'conf';

import * as RoonService from '../roonService.js';
import { createHandlers } from '../handlers.js';
import { createStoreDefaults } from '../storeDefaults.js';
import { createWebServer } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(
  process.env.DATA_DIR || path.join(projectRoot, 'data')
);
const ROON_HOST = process.env.ROON_HOST?.trim() || null;
const ROON_PORT = parseInt(process.env.ROON_PORT || '9330', 10);

const { version } = JSON.parse(
  fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')
);

// No OS keychain in a server/container: tokens are stored in plain text in
// DATA_DIR. roonService already supports this fallback.
const noEncryption = {
  isEncryptionAvailable: () => false,
  encryptString: () => {
    throw new Error('Encryption not available');
  },
  decryptString: () => {
    throw new Error('Encryption not available');
  },
};

function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const store = new Conf({
    cwd: DATA_DIR,
    configName: 'config',
    defaults: createStoreDefaults(),
  });

  if (ROON_HOST) {
    // Environment wins over settings saved from the UI
    store.set('connectionSettings', {
      mode: 'manual',
      host: ROON_HOST,
      port: ROON_PORT,
    });
  }

  // The broadcast function exists only once the server is created, but the
  // Roon service may emit before then; route through a late-bound function.
  let broadcast = () => {};
  const emit = payload => broadcast(payload);

  const handlers = createHandlers({ store, emit });

  const web = createWebServer({
    handlers,
    staticDir: path.join(projectRoot, 'renderer'),
    getSnapshot: () => {
      const core = RoonService.getCore();
      const events = [
        core
          ? {
              type: 'core',
              status: 'paired',
              coreDisplayName: core.display_name,
            }
          : { type: 'core', status: 'unpaired' },
        { type: 'zones', zones: RoonService.getZonesCache() },
      ];
      const profiles = RoonService.getProfilesCache();
      if (profiles?.length) {
        events.push({
          type: 'profiles',
          profiles,
          currentProfile: RoonService.getCurrentProfile(),
        });
      }
      return events;
    },
    getImage: (imageKey, options) =>
      RoonService.getImageBytes(imageKey, options),
    getHealth: () => ({
      version,
      paired: !!RoonService.getCore(),
    }),
  });
  broadcast = web.broadcast;

  RoonService.initialize(store, {
    dataDirectory: DATA_DIR,
    appVersion: version,
    safeStorage: noEncryption,
    emit,
    extensionIdentity: {
      extension_id: 'com.markmcc.roonrandom.web',
      display_name: 'Roon Random Album (Web)',
    },
  });

  web.server.listen(PORT, HOST, () => {
    console.log(`Roon Random Album (Web) v${version}`);
    console.log(`Data directory: ${DATA_DIR}`);
    console.log(
      ROON_HOST
        ? `Roon Core: ${ROON_HOST}:${ROON_PORT} (from ROON_HOST)`
        : 'Roon Core: using saved settings (auto-discovery by default)'
    );
    console.log(`Listening on http://localhost:${PORT}`);
    for (const address of lanAddresses()) {
      console.log(`             http://${address}:${PORT}`);
    }
  });

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down...`);
    const forceExit = setTimeout(() => process.exit(0), 5000);
    forceExit.unref();
    await web.close();
    process.exit(0);
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter(i => i && i.family === 'IPv4' && !i.internal)
    .map(i => i.address);
}

main();
