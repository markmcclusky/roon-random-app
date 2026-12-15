/**
 * Tests for the web server transport (server/app.js)
 *
 * Starts a real HTTP server on a random port with fake handlers; no Roon.
 */

import { describe, test, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import WebSocket from 'ws';
import { createWebServer, isSameOrigin } from '../server/app.js';

let web;
let baseUrl;
let staticDir;
const handlers = {
  'roon:echo': vi.fn(async (...args) => args),
  'roon:nothing': vi.fn(async () => undefined),
  'roon:fail': vi.fn(async () => {
    throw new Error('Invalid zone ID');
  }),
};
const snapshot = [
  { type: 'core', status: 'paired' },
  { type: 'zones', zones: [] },
];

beforeAll(async () => {
  staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rra-static-'));
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<h1>hi</h1>');
  fs.mkdirSync(path.join(staticDir, 'components'));
  fs.writeFileSync(path.join(staticDir, 'components', 'a.js'), 'export {}');
  fs.writeFileSync(path.join(os.tmpdir(), 'rra-secret.txt'), 'secret');

  web = createWebServer({
    handlers,
    staticDir,
    getSnapshot: () => snapshot,
    getHealth: () => ({ paired: true }),
  });
  await new Promise(resolve => web.server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${web.server.address().port}`;
});

afterAll(async () => {
  await web.close();
  fs.rmSync(staticDir, { recursive: true, force: true });
});

function invoke(body, headers = {}) {
  return fetch(`${baseUrl}/api/invoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('POST /api/invoke', () => {
  test('calls the handler with args and returns its result', async () => {
    const res = await invoke({ channel: 'roon:echo', args: ['a', 2, null] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: ['a', 2, null] });
  });

  test('defaults args to an empty array', async () => {
    await invoke({ channel: 'roon:echo' });
    expect(handlers['roon:echo']).toHaveBeenLastCalledWith();
  });

  test('returns null for handlers that return nothing', async () => {
    const res = await invoke({ channel: 'roon:nothing' });
    expect(await res.json()).toEqual({ result: null });
  });

  test('returns handler errors as 500 with the message', async () => {
    const res = await invoke({ channel: 'roon:fail' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Invalid zone ID' });
  });

  test('rejects unknown and inherited channels', async () => {
    expect((await invoke({ channel: 'roon:nope' })).status).toBe(404);
    expect((await invoke({ channel: 'toString' })).status).toBe(404);
    expect((await invoke({ channel: '__proto__' })).status).toBe(404);
  });

  test('rejects malformed requests', async () => {
    expect((await invoke('{not json')).status).toBe(400);
    expect((await invoke({ channel: 'roon:echo', args: 'x' })).status).toBe(
      400
    );
    expect(
      (await invoke({ channel: 'roon:echo' }, { 'Content-Type': 'text/plain' }))
        .status
    ).toBe(415);
    const get = await fetch(`${baseUrl}/api/invoke`);
    expect(get.status).toBe(405);
  });

  test('rejects cross-origin browser requests', async () => {
    const res = await invoke(
      { channel: 'roon:echo' },
      { Origin: 'http://evil.example' }
    );
    expect(res.status).toBe(403);
  });

  test('accepts same-origin browser requests', async () => {
    const res = await invoke({ channel: 'roon:echo' }, { Origin: baseUrl });
    expect(res.status).toBe(200);
  });

  test('rejects oversized bodies', async () => {
    const res = await invoke({
      channel: 'roon:echo',
      args: ['x'.repeat(1024 * 1024 + 10)],
    }).catch(() => null);
    // The server may reset the socket mid-upload; either outcome is a rejection
    if (res) expect(res.status).toBe(413);
  });
});

describe('GET /api/health', () => {
  test('reports ok with extra fields', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(await res.json()).toEqual({ ok: true, paired: true });
  });
});

describe('static files', () => {
  test('serves index.html at /', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    expect(await res.text()).toBe('<h1>hi</h1>');
  });

  test('serves nested JS modules with a JS content type', async () => {
    const res = await fetch(`${baseUrl}/components/a.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/javascript/);
  });

  test('returns 404 for missing files and unknown API routes', async () => {
    expect((await fetch(`${baseUrl}/missing.js`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/api/missing`)).status).toBe(404);
  });

  test('does not serve files outside the static directory', async () => {
    const res = await fetch(`${baseUrl}/..%2Frra-secret.txt`);
    expect([403, 404]).toContain(res.status);
    expect(await res.text()).not.toBe('secret');
  });
});

describe('WebSocket /api/events', () => {
  function connect(headers = {}) {
    const ws = new WebSocket(`${baseUrl.replace('http', 'ws')}/api/events`, {
      headers,
    });
    const messages = [];
    ws.on('message', data => messages.push(JSON.parse(data.toString())));
    return { ws, messages };
  }

  async function waitFor(condition) {
    for (let i = 0; i < 100; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('Timed out');
  }

  test('sends the snapshot on connect, then broadcasts', async () => {
    const { ws, messages } = connect();
    await waitFor(() => messages.length === snapshot.length);
    expect(messages).toEqual(snapshot);

    web.broadcast({ type: 'nowPlaying', zoneId: 'z1' });
    await waitFor(() => messages.length === snapshot.length + 1);
    expect(messages.at(-1)).toEqual({ type: 'nowPlaying', zoneId: 'z1' });
    ws.close();
  });

  test('rejects cross-origin upgrades', async () => {
    const { ws } = connect({ Origin: 'http://evil.example' });
    const error = await new Promise(resolve => ws.on('error', resolve));
    expect(error.message).toMatch(/403/);
  });
});

describe('isSameOrigin', () => {
  test('allows missing origin and matching host only', () => {
    expect(isSameOrigin({ headers: { host: 'a:3000' } })).toBe(true);
    expect(
      isSameOrigin({ headers: { host: 'a:3000', origin: 'http://a:3000' } })
    ).toBe(true);
    expect(
      isSameOrigin({ headers: { host: 'a:3000', origin: 'http://b:3000' } })
    ).toBe(false);
    expect(isSameOrigin({ headers: { host: 'a', origin: 'garbage' } })).toBe(
      false
    );
  });
});
