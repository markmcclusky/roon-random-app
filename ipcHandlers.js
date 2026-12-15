/**
 * IPC Handlers - Electron adapter for the shared handler table
 *
 * Registers every handler from handlers.js with ipcMain. All validation and
 * business logic lives in handlers.js so the web server can reuse it.
 */

import { ipcMain } from 'electron';
import { createHandlers } from './handlers.js';

/**
 * Registers all IPC handlers for communication between main and renderer processes
 * @param {Object} store - Electron store instance for persistent data
 * @param {Function} emit - Sends a 'roon:event' payload to the renderer
 */
export function registerIpcHandlers(store, emit) {
  const handlers = createHandlers({ store, emit });

  for (const [channel, handler] of Object.entries(handlers)) {
    // Drop the IpcMainInvokeEvent; handlers only take renderer arguments
    ipcMain.handle(channel, (_event, ...args) => handler(...args));
  }

  console.log('All IPC handlers registered successfully');
}
