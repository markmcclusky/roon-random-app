/**
 * Tests for per-device zone handling in roonService.js
 */

import { beforeEach, expect, test, vi } from 'vitest';
import RoonApi from 'node-roon-api';

vi.mock('fs', () => ({ default: { readFileSync: vi.fn(() => '{}') } }));
vi.mock('fs/promises', () => ({
  default: { mkdir: vi.fn(), writeFile: vi.fn(), rename: vi.fn() },
}));
vi.mock('node-roon-api', () => ({
  default: vi.fn(function () {
    this.init_services = vi.fn();
    this.start_discovery = vi.fn();
  }),
}));
vi.mock('node-roon-api-browse', () => ({ default: vi.fn() }));
vi.mock('node-roon-api-transport', () => ({ default: vi.fn() }));
vi.mock('node-roon-api-image', () => ({ default: vi.fn() }));

const zone = (id, song) => ({
  zone_id: id,
  display_name: id,
  state: 'playing',
  outputs: [],
  now_playing: { three_line: { line1: song, line2: 'Artist', line3: 'Album' } },
});

let service;
let runWithZone;
let emit;
let store;
let onZones;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  for (const method of ['log', 'warn', 'error', 'time', 'timeEnd']) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }

  const data = { lastZoneId: 'office' };
  store = {
    get: vi.fn(key => data[key]),
    set: vi.fn((key, value) => {
      data[key] = value;
    }),
  };
  emit = vi.fn();

  service = await import('../roonService.js');
  // Same module instance roonService uses (resetModules creates new ones)
  ({ runWithZone } = await import('../zoneContext.js'));
  service.initialize(store, {
    dataDirectory: '/tmp/rra-zones',
    appVersion: '0.0.0',
    safeStorage: { isEncryptionAvailable: () => false },
    emit,
  });

  RoonApi.mock.calls[0][0].core_paired({
    display_name: 'Test Core',
    services: {
      RoonApiBrowse: { browse: vi.fn((_opts, cb) => cb('unavailable')) },
      RoonApiTransport: {
        subscribe_zones: vi.fn(cb => {
          onZones = cb;
        }),
      },
      RoonApiImage: { get_image: vi.fn() },
    },
  });

  onZones('Subscribed', {
    zones: [zone('office', 'Song A'), zone('kitchen', 'Song B')],
  });
  await vi.advanceTimersByTimeAsync(200);
  vi.useRealTimers();
});

const eventsOfType = type =>
  emit.mock.calls.map(c => c[0]).filter(e => e.type === type);

test('falls back to the saved zone outside a request', () => {
  expect(service.getSelectedZoneId()).toBe('office');
});

test('uses the request zone when it exists', () => {
  expect(runWithZone('kitchen', () => service.getSelectedZoneId())).toBe(
    'kitchen'
  );
});

test('ignores a request zone that no longer exists', () => {
  expect(runWithZone('garage', () => service.getSelectedZoneId())).toBe(
    'office'
  );
});

test('emits initial now playing for every zone', () => {
  const zoneIds = eventsOfType('nowPlaying').map(e => e.zoneId);
  expect(zoneIds.sort()).toEqual(['kitchen', 'office']);
});

test('emits track changes and seek updates for non-saved zones too', () => {
  emit.mockClear();
  onZones('Changed', {
    zones_changed: [zone('kitchen', 'Song C')],
    zones_seek_changed: [{ zone_id: 'kitchen', seek_position: 42 }],
  });

  expect(eventsOfType('nowPlaying')).toEqual([
    expect.objectContaining({ zoneId: 'kitchen' }),
  ]);
  expect(eventsOfType('nowPlaying')[0].meta.song).toBe('Song C');
  expect(eventsOfType('seekPosition')).toEqual([
    expect.objectContaining({ zoneId: 'kitchen', seek_position: 42 }),
  ]);
});

test('does not re-emit now playing for unchanged zones', () => {
  emit.mockClear();
  onZones('Changed', { zones_changed: [zone('kitchen', 'Song B')] });
  expect(eventsOfType('nowPlaying')).toEqual([]);
});
