/**
 * Tests for the transport-neutral handler table (handlers.js)
 *
 * Runs without Electron: proves the handlers can back both the Electron IPC
 * adapter and the web server.
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

vi.mock('electron', () => {
  throw new Error('handlers.js must not import Electron');
});

vi.mock('../roonService.js', () => ({
  getCore: vi.fn(() => ({ display_name: 'Test Core' })),
  getFilters: vi.fn(() => ({ genres: [] })),
  setFilters: vi.fn(f => f),
  setLastZone: vi.fn(),
  getSelectedZoneId: vi.fn(() => 'zone-1'),
  getZoneNowPlaying: vi.fn(),
  getZonesCache: vi.fn(() => []),
  getRawZones: vi.fn(() => []),
  getTransport: vi.fn(),
  getConnectionSettings: vi.fn(),
  setConnectionSettings: vi.fn(s => s),
  testConnection: vi.fn(),
  reconnect: vi.fn(),
  listProfiles: vi.fn(),
  switchProfile: vi.fn(),
  getCurrentProfile: vi.fn(),
  listGenres: vi.fn(async () => []),
  getSubgenres: vi.fn(),
  pickRandomAlbumAndPlay: vi.fn(),
  playAlbumByName: vi.fn(),
  playRandomAlbumByArtist: vi.fn(),
  getImageDataUrl: vi.fn(),
  seekToPosition: vi.fn(),
}));

const RoonService = await import('../roonService.js');
const { createHandlers, CHANNELS } = await import('../handlers.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeStore(initial = {}) {
  const data = { ...initial };
  return {
    get: vi.fn(key => data[key]),
    set: vi.fn((key, value) => {
      data[key] = value;
    }),
  };
}

describe('createHandlers', () => {
  let store;
  let emit;
  let handlers;

  beforeEach(() => {
    vi.clearAllMocks();
    RoonService.getSelectedZoneId.mockReturnValue('zone-1');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    store = makeStore({ lastZoneId: 'zone-1' });
    emit = vi.fn();
    handlers = createHandlers({ store, emit });
  });

  test('requires a store and an emit function', () => {
    expect(() => createHandlers({ emit })).toThrow(/Store/);
    expect(() => createHandlers({ store })).toThrow(/emit/);
  });

  test('registers a handler for every channel', () => {
    expect(Object.keys(handlers).sort()).toEqual(
      Object.values(CHANNELS).sort()
    );
  });

  test('covers every channel the Electron preload exposes', () => {
    const preload = fs.readFileSync(
      path.join(__dirname, '..', 'preload.cjs'),
      'utf8'
    );
    const invoked = [...preload.matchAll(/invoke\('([^']+)'/g)].map(m => m[1]);
    expect(invoked.length).toBeGreaterThan(0);
    for (const channel of invoked) {
      expect(handlers).toHaveProperty([channel]);
    }
  });

  test('getState reports pairing and selected zone', async () => {
    expect(await handlers[CHANNELS.GET_STATE]()).toEqual({
      paired: true,
      coreName: 'Test Core',
      lastZoneId: 'zone-1',
      filters: { genres: [] },
    });
  });

  test('selectZone validates, stores, and emits now playing', async () => {
    const meta = { song: 'Song' };
    RoonService.getZoneNowPlaying.mockReturnValue(meta);

    await handlers[CHANNELS.SELECT_ZONE]('zone-2');

    expect(RoonService.setLastZone).toHaveBeenCalledWith('zone-2');
    expect(emit).toHaveBeenCalledWith({
      type: 'nowPlaying',
      meta,
      zoneId: 'zone-2',
    });
    await expect(handlers[CHANNELS.SELECT_ZONE]('')).rejects.toThrow(
      /Invalid zone ID/
    );
  });

  test('selectZone does not emit when nothing is playing', async () => {
    RoonService.getZoneNowPlaying.mockReturnValue(null);
    await handlers[CHANNELS.SELECT_ZONE]('zone-2');
    expect(emit).not.toHaveBeenCalled();
  });

  test('refreshNowPlaying emits for the stored zone', async () => {
    const meta = { song: 'Song' };
    RoonService.getZoneNowPlaying.mockReturnValue(meta);

    expect(await handlers[CHANNELS.REFRESH_NOW_PLAYING]()).toBe(meta);
    expect(emit).toHaveBeenCalledWith({
      type: 'nowPlaying',
      meta,
      zoneId: 'zone-1',
    });
  });

  test('setFilters rejects invalid input', async () => {
    await expect(handlers[CHANNELS.SET_FILTERS](null)).rejects.toThrow(
      /must be an object/
    );
    await expect(
      handlers[CHANNELS.SET_FILTERS]({ genres: 'Jazz' })
    ).rejects.toThrow(/filters.genres/);
  });

  test('setConnectionSettings parses port without mutating input', async () => {
    const settings = { mode: 'manual', host: '10.0.0.5', port: '9330' };
    await handlers[CHANNELS.SET_CONNECTION_SETTINGS](settings);
    expect(RoonService.setConnectionSettings).toHaveBeenCalledWith({
      mode: 'manual',
      host: '10.0.0.5',
      port: 9330,
    });
    expect(settings.port).toBe('9330');
    await expect(
      handlers[CHANNELS.SET_CONNECTION_SETTINGS]({ port: 70000 })
    ).rejects.toThrow(/Invalid port/);
  });

  test('transport control rejects unknown actions', async () => {
    await expect(
      handlers[CHANNELS.TRANSPORT_CONTROL]('explode')
    ).rejects.toThrow(/Invalid transport action/);
  });

  test('transport control sends to the selected zone', async () => {
    const zone = { zone_id: 'zone-1' };
    const transport = { control: vi.fn((_z, _a, cb) => cb(false)) };
    RoonService.getRawZones.mockReturnValue([zone]);
    RoonService.getTransport.mockReturnValue(transport);

    await handlers[CHANNELS.TRANSPORT_CONTROL]('playpause');
    expect(transport.control).toHaveBeenCalledWith(
      zone,
      'playpause',
      expect.any(Function)
    );
  });

  test('getImage returns null instead of throwing', async () => {
    expect(await handlers[CHANNELS.GET_IMAGE]('')).toBeNull();
    RoonService.getImageDataUrl.mockRejectedValue(new Error('boom'));
    expect(await handlers[CHANNELS.GET_IMAGE]('key')).toBeNull();
  });

  test('does not rate-limit genre listing', async () => {
    await handlers[CHANNELS.LIST_GENRES]();
    await expect(handlers[CHANNELS.LIST_GENRES]()).resolves.toEqual([]);
  });

  test('guards against double-clicks on play, per zone', async () => {
    const play = handlers[CHANNELS.PLAY_RANDOM_ALBUM];
    await play([]);
    await expect(play([])).rejects.toThrow(/Rate limit/);

    // A different device's zone is not blocked
    RoonService.getSelectedZoneId.mockReturnValue('zone-2');
    await expect(play([])).resolves.toBeUndefined();
  });

  test('uses the caller zone for state and transport', async () => {
    RoonService.getSelectedZoneId.mockReturnValue('zone-9');
    expect((await handlers[CHANNELS.GET_STATE]()).lastZoneId).toBe('zone-9');

    const zone = { zone_id: 'zone-9' };
    const transport = { control: vi.fn((_z, _a, cb) => cb(false)) };
    RoonService.getRawZones.mockReturnValue([{ zone_id: 'zone-1' }, zone]);
    RoonService.getTransport.mockReturnValue(transport);
    await handlers[CHANNELS.TRANSPORT_CONTROL]('pause');
    expect(transport.control.mock.calls[0][0]).toBe(zone);
  });
});
