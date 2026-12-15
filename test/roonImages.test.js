/**
 * Tests for album art retrieval and caching in roonService.js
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

let service;
let getImage;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  for (const method of ['log', 'warn', 'error', 'time', 'timeEnd']) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }

  service = await import('../roonService.js');
  service.initialize(
    { get: vi.fn(), set: vi.fn() },
    {
      dataDirectory: '/tmp/rra-images',
      appVersion: '0.0.0',
      safeStorage: { isEncryptionAvailable: () => false },
      emit: vi.fn(),
    }
  );

  getImage = vi.fn((key, opts, cb) =>
    cb(false, 'image/jpeg', Buffer.from(`${key}@${opts.width}`))
  );
  const options = RoonApi.mock.calls[0][0];
  options.core_paired({
    display_name: 'Test Core',
    services: {
      RoonApiBrowse: { browse: vi.fn((_opts, cb) => cb('unavailable')) },
      RoonApiTransport: { subscribe_zones: vi.fn() },
      RoonApiImage: { get_image: getImage },
    },
  });
});

test('returns bytes and content type with default size options', async () => {
  const image = await service.getImageBytes('key1');
  expect(image.contentType).toBe('image/jpeg');
  expect(image.body.toString()).toBe('key1@512');
  expect(getImage).toHaveBeenCalledWith(
    'key1',
    { scale: 'fit', width: 512, height: 512, format: 'image/jpeg' },
    expect.any(Function)
  );
});

test('caches repeated requests for the same rendition', async () => {
  await service.getImageBytes('key1');
  await service.getImageBytes('key1');
  expect(getImage).toHaveBeenCalledTimes(1);
});

test('keeps different sizes of the same image separate', async () => {
  const small = await service.getImageBytes('key1', {
    width: 100,
    height: 100,
  });
  const large = await service.getImageBytes('key1', {
    width: 800,
    height: 800,
  });
  expect(small.body.toString()).toBe('key1@100');
  expect(large.body.toString()).toBe('key1@800');
  expect(getImage).toHaveBeenCalledTimes(2);
});

test('returns null when Roon has no image', async () => {
  getImage.mockImplementation((_k, _o, cb) => cb('NotFound'));
  expect(await service.getImageBytes('missing')).toBeNull();
});

test('getImageDataUrl encodes the same bytes', async () => {
  const dataUrl = await service.getImageDataUrl('key1');
  expect(dataUrl).toBe(
    `data:image/jpeg;base64,${Buffer.from('key1@512').toString('base64')}`
  );
});
