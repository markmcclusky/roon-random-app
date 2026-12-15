/**
 * Tests for the browser bridge (renderer/webBridge.js)
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  METHODS,
  createWebRoonApi,
  trimTrailingUndefined,
} from '../renderer/webBridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

class FakeWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

let fetch;
let api;

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.instances = [];
  fetch = vi.fn(async () => jsonResponse(200, { result: 'ok' }));
  api = createWebRoonApi({
    fetch,
    WebSocket: FakeWebSocket,
    location: { protocol: 'http:', host: 'nas.local:3000' },
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('method mapping', () => {
  test('matches the Electron preload exactly', () => {
    const preload = fs.readFileSync(
      path.join(__dirname, '..', 'preload.cjs'),
      'utf8'
    );
    const preloadMethods = Object.fromEntries(
      [...preload.matchAll(/(\w+): [^:]*?invoke\('([^']+)'/g)].map(m => [
        m[1],
        m[2],
      ])
    );
    expect(METHODS).toEqual(preloadMethods);
  });

  test('exposes every method plus onEvent', () => {
    expect(Object.keys(api).sort()).toEqual(
      [...Object.keys(METHODS), 'onEvent'].sort()
    );
  });
});

describe('requests', () => {
  test('posts channel and args as JSON and returns the result', async () => {
    expect(await api.playAlbumByName('Kind of Blue', 'Miles Davis')).toBe('ok');
    expect(fetch).toHaveBeenCalledWith('/api/invoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'roon:playAlbumByName',
        args: ['Kind of Blue', 'Miles Davis'],
      }),
    });
  });

  test('drops trailing undefined args so optional params stay omitted', async () => {
    await api.getImage('key', undefined);
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.args).toEqual(['key']);
  });

  test('rejects with the server error message', async () => {
    fetch.mockResolvedValue(jsonResponse(500, { error: 'Invalid zone ID' }));
    await expect(api.selectZone('')).rejects.toThrow('Invalid zone ID');
  });

  test('rejects with the status when the body is not JSON', async () => {
    fetch.mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error('not json');
      },
    });
    await expect(api.getState()).rejects.toThrow('Request failed (502)');
  });
});

describe('events', () => {
  test('opens one socket lazily and delivers parsed events', () => {
    expect(FakeWebSocket.instances).toHaveLength(0);

    const a = vi.fn();
    const b = vi.fn();
    api.onEvent(a);
    api.onEvent(b);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0].url).toBe(
      'ws://nas.local:3000/api/events'
    );

    FakeWebSocket.instances[0].onmessage({ data: '{"type":"zones"}' });
    expect(a).toHaveBeenCalledWith({ type: 'zones' });
    expect(b).toHaveBeenCalledWith({ type: 'zones' });
  });

  test('uses wss on https pages', () => {
    const secure = createWebRoonApi({
      fetch,
      WebSocket: FakeWebSocket,
      location: { protocol: 'https:', host: 'x' },
    });
    secure.onEvent(() => {});
    expect(FakeWebSocket.instances[0].url).toBe('wss://x/api/events');
  });

  test('unsubscribe stops delivery', () => {
    const listener = vi.fn();
    const unsubscribe = api.onEvent(listener);
    unsubscribe();
    FakeWebSocket.instances[0].onmessage({ data: '{"type":"zones"}' });
    expect(listener).not.toHaveBeenCalled();
  });

  test('ignores malformed messages and isolates listener errors', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const good = vi.fn();
    api.onEvent(() => {
      throw new Error('bad listener');
    });
    api.onEvent(good);
    const socket = FakeWebSocket.instances[0];
    socket.onmessage({ data: 'nope' });
    socket.onmessage({ data: '{"type":"zones"}' });
    expect(good).toHaveBeenCalledTimes(1);
  });

  test('reports disconnect and reconnects with backoff, never duplicating sockets', () => {
    const listener = vi.fn();
    api.onEvent(listener);

    FakeWebSocket.instances[0].onclose();
    expect(listener).toHaveBeenCalledWith({
      type: 'core',
      status: 'disconnected',
    });

    // A new subscriber while reconnect is pending must not open another socket
    api.onEvent(() => {});
    expect(FakeWebSocket.instances).toHaveLength(1);

    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances).toHaveLength(2);

    FakeWebSocket.instances[1].onclose();
    vi.advanceTimersByTime(1999);
    expect(FakeWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(3);

    // A successful open resets the backoff
    FakeWebSocket.instances[2].onopen();
    FakeWebSocket.instances[2].onclose();
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances).toHaveLength(4);
  });
});

describe('trimTrailingUndefined', () => {
  test('keeps nulls and inner undefined, drops trailing undefined', () => {
    expect(trimTrailingUndefined(['a', undefined, null, undefined])).toEqual([
      'a',
      undefined,
      null,
    ]);
    expect(trimTrailingUndefined([])).toEqual([]);
  });
});
