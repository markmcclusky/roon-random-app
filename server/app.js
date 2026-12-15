/**
 * Web server - HTTP + WebSocket transport for the shared handler table
 *
 * Routes:
 *   POST /api/invoke   { channel, args, zoneId? } → { result } | { error }
 *                      zoneId is the browser's own selected zone (per device)
 *   GET  /api/image/:key  album art bytes (?width&height&scale&format), cached forever
 *   GET  /api/health   liveness/readiness for Docker
 *   WS   /api/events   server → browser 'roon:event' payloads (JSON per message)
 *   GET  /*            static files from the renderer directory
 *
 * Knows nothing about Roon: it is given handlers, a static directory, and a
 * snapshot function for newly connected event clients.
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import { WebSocketServer } from 'ws';
import { runWithZone } from '../zoneContext.js';

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB
const WS_HEARTBEAT_MS = 30 * 1000;

const IMAGE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;
const IMAGE_SCALES = new Set(['fit', 'fill', 'stretch']);
const IMAGE_FORMATS = new Set(['image/jpeg', 'image/png']);
const MAX_IMAGE_SIZE = 2048;

/**
 * Parses and validates image query parameters
 * @param {URLSearchParams} params - width, height, scale, format (all optional)
 * @returns {Object|null} Options for getImage, or null if invalid
 */
export function parseImageOptions(params) {
  const options = {};

  for (const dimension of ['width', 'height']) {
    if (!params.has(dimension)) continue;
    const raw = params.get(dimension);
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || value < 1 || value > MAX_IMAGE_SIZE) return null;
    options[dimension] = value;
  }

  if (params.has('scale')) {
    if (!IMAGE_SCALES.has(params.get('scale'))) return null;
    options.scale = params.get('scale');
  }

  if (params.has('format')) {
    if (!IMAGE_FORMATS.has(params.get('format'))) return null;
    options.format = params.get('format');
  }

  return options;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

/**
 * Rejects cross-site browser requests. Requests without an Origin header
 * (curl, health checks) are allowed; browsers always send one for POST and
 * WebSocket upgrades, and it must match the Host the page was served from.
 * @param {http.IncomingMessage} req
 * @returns {boolean}
 */
export function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function sendJson(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(json);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(
          Object.assign(new Error('Request body too large'), { status: 413 })
        );
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { status: 400 }));
      }
    });

    req.on('error', reject);
  });
}

/**
 * Creates the web server (not yet listening)
 * @param {Object} options
 * @param {Object<string, Function>} options.handlers - channel → async handler
 * @param {string} options.staticDir - Directory served for non-API GETs
 * @param {Function} [options.getSnapshot] - Returns event payloads sent to each new WS client
 * @param {Function} [options.getHealth] - Returns extra fields for /api/health
 * @param {Function} [options.getImage] - (key, options) → Promise<{contentType, body}|null>
 * @returns {{ server: http.Server, broadcast: Function, close: Function }}
 */
export function createWebServer({
  handlers,
  staticDir,
  getSnapshot = () => [],
  getHealth = () => ({}),
  getImage = async () => null,
}) {
  const root = path.resolve(staticDir);

  async function handleInvoke(req, res) {
    if (!isSameOrigin(req)) {
      return sendJson(res, 403, { error: 'Cross-origin request rejected' });
    }

    // Requiring JSON forces a CORS preflight for any cross-site attempt
    const contentType = req.headers['content-type'] || '';
    if (!contentType.startsWith('application/json')) {
      return sendJson(res, 415, {
        error: 'Content-Type must be application/json',
      });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      return sendJson(res, error.status || 400, { error: error.message });
    }

    const { channel, args = [], zoneId = null } = body || {};
    if (typeof channel !== 'string' || !Object.hasOwn(handlers, channel)) {
      return sendJson(res, 404, { error: `Unknown channel: ${channel}` });
    }
    if (!Array.isArray(args)) {
      return sendJson(res, 400, { error: 'args must be an array' });
    }
    if (
      zoneId !== null &&
      (typeof zoneId !== 'string' || zoneId.length === 0 || zoneId.length > 200)
    ) {
      return sendJson(res, 400, { error: 'zoneId must be a non-empty string' });
    }

    try {
      // The browser's own selected zone applies to everything this call does
      const result = await runWithZone(zoneId, () =>
        handlers[channel](...args)
      );
      return sendJson(res, 200, {
        result: result === undefined ? null : result,
      });
    } catch (error) {
      return sendJson(res, 500, { error: error?.message || String(error) });
    }
  }

  async function handleImage(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const imageKey = url.pathname.slice('/api/image/'.length);
    const options = parseImageOptions(url.searchParams);

    if (!IMAGE_KEY_PATTERN.test(imageKey) || !options) {
      return sendJson(res, 400, { error: 'Invalid image request' });
    }

    const image = await getImage(imageKey, options);
    if (!image) {
      return sendJson(res, 404, { error: 'Image not found' });
    }

    res.writeHead(200, {
      'Content-Type': image.contentType,
      'Content-Length': image.body.length,
      // Roon image keys identify immutable content
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : image.body);
  }

  function serveStatic(req, res) {
    const { pathname } = new URL(req.url, 'http://localhost');
    let relative;
    try {
      relative = decodeURIComponent(pathname);
    } catch {
      res.writeHead(400).end('Bad request');
      return;
    }
    if (relative === '/' || relative === '') relative = '/index.html';

    const filePath = path.resolve(root, '.' + relative);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }

    fs.stat(filePath, (statError, stats) => {
      if (statError || !stats.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
        return;
      }

      const type =
        MIME_TYPES[path.extname(filePath).toLowerCase()] ||
        'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': stats.size,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(filePath).pipe(res);
    });
  }

  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');

    if (pathname === '/api/invoke') {
      if (req.method !== 'POST') {
        return sendJson(res, 405, { error: 'Method not allowed' });
      }
      handleInvoke(req, res).catch(error => {
        console.error('[server] invoke failed:', error);
        if (!res.headersSent) sendJson(res, 500, { error: 'Internal error' });
      });
      return;
    }

    if (pathname.startsWith('/api/image/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { error: 'Method not allowed' });
      }
      handleImage(req, res).catch(error => {
        console.error('[server] image failed:', error);
        if (!res.headersSent) sendJson(res, 500, { error: 'Internal error' });
      });
      return;
    }

    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, ...getHealth() });
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'Not found' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end('Method not allowed');
      return;
    }

    serveStatic(req, res);
  });

  // ---- WebSocket events ----
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname !== '/api/events' || !isSameOrigin(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  });

  wss.on('connection', ws => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('error', error => {
      console.warn('[server] WebSocket error:', error?.message || error);
    });

    // Bring the new client up to date (core status, zones, profiles, ...)
    try {
      for (const payload of getSnapshot()) {
        ws.send(JSON.stringify(payload));
      }
    } catch (error) {
      console.warn(
        '[server] Failed to send snapshot:',
        error?.message || error
      );
    }
  });

  // Drop clients that stopped answering (e.g. a phone that went to sleep)
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, WS_HEARTBEAT_MS);
  heartbeat.unref();

  /**
   * Sends an event payload to every connected browser
   * @param {Object} payload
   */
  function broadcast(payload) {
    const message = JSON.stringify(payload);
    for (const ws of wss.clients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(message);
      }
    }
  }

  /**
   * Closes all WebSocket clients and stops the HTTP server
   * @returns {Promise<void>}
   */
  function close() {
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    return new Promise(resolve => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  return { server, broadcast, close };
}
