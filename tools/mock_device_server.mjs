#!/usr/bin/env node
/**
 * Standalone host-side VLUU ESP32-S3 HTTP mock server for manual testing and
 * Studio real-device transport verification without physical hardware.
 *
 * Serves pre-compressed Studio assets from `firmware/data/www/` alongside the
 * complete `/api/v1/*` contract at http://127.0.0.1:8787 (default).
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const wwwDir = path.join(rootDir, 'firmware', 'data', 'www');
const port = Number(process.env.VLUU_MOCK_PORT || 8787);

// Lightweight self-contained runner that mirrors studio/tests/helpers/mockDeviceServer.ts
// so it executes directly in plain Node without a TypeScript compiler step.
const FACTORY_RESET_TOKEN = 'RESET-VLUU';
const MAX_FILE_BYTES = 512 * 1024;
const MAX_MEDIA_ITEMS = 24;
const BUDGET_BYTES = 2 * 1024 * 1024;
const MIME_BY_KIND = { jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif' };
const EXT_BY_KIND = { jpeg: 'jpg', png: 'png', gif: 'gif' };

const state = {
  deviceId: 'VLUU-MOCK',
  firmwareVersion: '0.3.0',
  items: [],
  activeId: null,
  seq: 0,
  settings: {
    brightness: 85,
    sleepTimeoutSec: 60,
    slideshowEnabled: false,
    slideshowIntervalSec: 5,
  },
  playback: {
    asleep: false,
    paused: false,
    slideshowActive: false,
    currentGifFrame: 0,
    currentGifLoop: 0,
    gifFinished: false,
  },
  startedAt: Date.now(),
};

function sendJson(res, status, payload, extra = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(body);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

function staticContentType(relPath) {
  if (relPath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (relPath.endsWith('.js') || relPath.endsWith('.mjs')) return 'application/javascript; charset=utf-8';
  if (relPath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (relPath.endsWith('.svg')) return 'image/svg+xml';
  if (relPath.endsWith('.woff2')) return 'font/woff2';
  if (relPath.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function detectKind(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }
  if (buf.length >= 6) {
    const sig = buf.subarray(0, 6).toString('ascii');
    if (sig === 'GIF87a' || sig === 'GIF89a') return 'gif';
  }
  return null;
}

async function readBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

function wireState() {
  const usedBytes = state.items.reduce((s, x) => s + x.size, 0);
  state.playback.slideshowActive =
    state.settings.slideshowEnabled && !state.playback.asleep && !state.playback.paused && state.items.length >= 2;
  return {
    device: {
      id: state.deviceId,
      ssid: state.deviceId,
      firmwareVersion: state.firmwareVersion,
      apiVersion: 'v1',
      display: { width: 240, height: 240 },
      storage: {
        totalBytes: BUDGET_BYTES,
        usedBytes,
        maxItems: MAX_MEDIA_ITEMS,
        fsTotalBytes: 2752512,
        fsUsedBytes: usedBytes + 213057,
        webAssetsBytes: 213057,
      },
      capabilities: {
        gpioMapVerified: false,
        backlightPwmVerified: false,
        batteryMonitorVerified: false,
        chargerVerified: false,
        psramAvailable: true,
        psramBytes: 2097152,
        flashBytes: 4194304,
        displayInitialized: true,
        storageMounted: true,
        wifiOnDemand: true,
        factoryResetSupported: true,
      },
    },
    settings: { ...state.settings },
    activeId: state.activeId,
    items: state.items.map(({ bytes: _bytes, ...meta }) => meta),
    playback: { ...state.playback },
  };
}

const server = http.createServer(async (req, res) => {
  const method = req.method || 'GET';
  const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
  const pathname = url.pathname;

  if (!pathname.startsWith('/api/')) {
    const cleanRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    if (cleanRel.includes('..') || cleanRel.includes('\\')) {
      return sendError(res, 400, 'bad_request', 'Invalid path.');
    }
    const rawPath = path.join(wwwDir, cleanRel);
    const gzPath = `${rawPath}.gz`;
    let chosen = null;
    let gzip = false;
    let logical = cleanRel;
    if (fs.existsSync(gzPath)) {
      chosen = gzPath;
      gzip = true;
    } else if (fs.existsSync(rawPath) && fs.statSync(rawPath).isFile()) {
      chosen = rawPath;
    } else if (!cleanRel.includes('.') && fs.existsSync(path.join(wwwDir, 'index.html.gz'))) {
      chosen = path.join(wwwDir, 'index.html.gz');
      gzip = true;
      logical = 'index.html';
    }
    if (!chosen) return sendError(res, 404, 'not_found', 'Asset not found.');
    const data = fs.readFileSync(chosen);
    const headers = {
      'Content-Type': staticContentType(logical),
      'Content-Length': String(data.length),
      'Cache-Control': logical.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    };
    if (gzip) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    return res.end(data);
  }

  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host && origin !== `http://${host}`) {
    return sendError(res, 403, 'forbidden', 'Cross-origin requests are blocked.');
  }

  if (pathname === '/api/v1/health' && method === 'GET') {
    return sendJson(res, 200, { ok: true, uptimeMs: Date.now() - state.startedAt, wifiActive: true, storageMounted: true });
  }
  if (pathname === '/api/v1/state' && method === 'GET') return sendJson(res, 200, wireState());
  if (pathname === '/api/v1/storage' && method === 'GET') return sendJson(res, 200, wireState().device.storage);
  if (pathname === '/api/v1/settings' && method === 'GET') return sendJson(res, 200, state.settings);

  if (pathname === '/api/v1/settings' && method === 'PATCH') {
    const raw = await readBody(req, 4096);
    if (!raw) return sendError(res, 413, 'payload_too_large', 'JSON too large.');
    const patch = JSON.parse(raw.toString('utf8'));
    Object.assign(state.settings, patch);
    return sendJson(res, 200, state.settings);
  }

  if (pathname === '/api/v1/playback' && method === 'POST') {
    const raw = await readBody(req, 4096);
    if (!raw) return sendError(res, 413, 'payload_too_large', 'JSON too large.');
    const { action } = JSON.parse(raw.toString('utf8'));
    if (action === 'play') state.playback.paused = false;
    else if (action === 'pause') state.playback.paused = true;
    else if (action === 'toggle_pause') state.playback.paused = !state.playback.paused;
    else if (action === 'wake') state.playback.asleep = false;
    else if (action === 'sleep') state.playback.asleep = true;
    else if ((action === 'next' || action === 'prev') && state.items.length > 1) {
      const idx = Math.max(0, state.items.findIndex((i) => i.id === state.activeId));
      state.activeId = state.items[(idx + (action === 'next' ? 1 : -1) + state.items.length) % state.items.length].id;
    }
    return sendJson(res, 200, { activeId: state.activeId, playback: wireState().playback });
  }

  if (pathname === '/api/v1/active' && method === 'PUT') {
    const raw = await readBody(req, 4096);
    if (!raw) return sendError(res, 413, 'payload_too_large', 'JSON too large.');
    const { mediaId } = JSON.parse(raw.toString('utf8'));
    state.activeId = mediaId;
    return sendJson(res, 200, { activeId: state.activeId });
  }

  if (pathname === '/api/v1/factory-reset' && method === 'POST') {
    const raw = await readBody(req, 4096);
    if (!raw) return sendError(res, 413, 'payload_too_large', 'JSON too large.');
    const { confirm } = JSON.parse(raw.toString('utf8'));
    if (confirm !== FACTORY_RESET_TOKEN) return sendError(res, 400, 'bad_request', 'Invalid confirmation token.');
    state.items = [];
    state.activeId = null;
    state.settings = { brightness: 85, sleepTimeoutSec: 60, slideshowEnabled: false, slideshowIntervalSec: 5 };
    return sendJson(res, 200, { ok: true, reset: true });
  }

  if (pathname === '/api/v1/media' && method === 'POST') {
    const body = await readBody(req, MAX_FILE_BYTES);
    if (!body) return sendError(res, 413, 'payload_too_large', 'Exceeds 512 KiB.');
    const kind = detectKind(body);
    if (!kind) return sendError(res, 400, 'invalid_media', 'Unsupported bytes.');
    if (state.items.length >= MAX_MEDIA_ITEMS) return sendError(res, 409, 'library_full', 'Library full.');
    state.seq += 1;
    const id = `m_${String(state.seq).padStart(6, '0')}`;
    const now = Date.now();
    const record = {
      id,
      name: (url.searchParams.get('name') || id).slice(0, 40),
      fileName: url.searchParams.get('filename') || `${id}.${EXT_BY_KIND[kind]}`,
      kind,
      mimeType: MIME_BY_KIND[kind],
      size: body.length,
      width: 240,
      height: 240,
      createdAt: now,
      updatedAt: now,
      bytes: body,
    };
    state.items.push(record);
    if (!state.activeId) state.activeId = id;
    const { bytes: _bytes, ...meta } = record;
    return sendJson(res, 201, meta, { Location: `/api/v1/media/${id}/content` });
  }

  const contentMatch = /^\/api\/v1\/media\/([A-Za-z0-9_-]{1,40})\/content$/.exec(pathname);
  if (contentMatch) {
    const item = state.items.find((i) => i.id === contentMatch[1]);
    if (!item) return sendError(res, 404, 'not_found', 'Not found.');
    if (method === 'GET') {
      res.writeHead(200, {
        'Content-Type': item.mimeType,
        'Content-Length': String(item.bytes.length),
        'Cache-Control': 'no-store',
      });
      return res.end(item.bytes);
    }
  }

  return sendError(res, 404, 'not_found', 'Route not found.');
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[vluu-mock] Serving VLUU M3 mock API + embedded Studio at http://127.0.0.1:${port}/`);
  if (!fs.existsSync(path.join(wwwDir, 'index.html.gz'))) {
    console.log('[vluu-mock] Note: run `node tools/build_embedded_fs.mjs` to populate firmware/data/www/');
  }
});
