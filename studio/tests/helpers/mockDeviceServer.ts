import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  DEFAULT_SETTINGS,
  DISPLAY_SIZE,
  EXTENSION_BY_KIND,
  FACTORY_RESET_TOKEN,
  MAX_BRIGHTNESS,
  MAX_FILE_BYTES,
  MAX_MEDIA_ITEMS,
  MAX_NAME_LENGTH,
  MAX_TOTAL_BYTES,
  MIME_BY_KIND,
  MIN_BRIGHTNESS,
  SLEEP_VALUES,
  SLIDESHOW_OPTIONS,
} from '../../src/domain/constants';
import { parseGif } from '../../src/domain/gif';
import type {
  DeviceCapabilities,
  DevicePlaybackState,
  DeviceSettings,
  GifInfo,
  MediaKind,
  PlaybackAction,
} from '../../src/domain/types';
import { detectMediaKind, nameFromFileName, normalizeName } from '../../src/domain/validation';

export interface MockStoredItem {
  id: string;
  name: string;
  fileName: string;
  kind: MediaKind;
  size: number;
  width: number;
  height: number;
  createdAt: number;
  updatedAt: number;
  gif?: GifInfo;
  bytes: Buffer;
}

export interface MockDeviceFaults {
  failNextGet503Count: number;
  forceBusy: boolean;
  forceStorageError: boolean;
  truncateNextContentBytes: number;
}

export interface MockDeviceOptions {
  deviceId?: string;
  firmwareVersion?: string;
  budgetBytes?: number;
  staticDir?: string;
  strictOrigin?: boolean;
  capabilities?: Partial<DeviceCapabilities>;
}

const MAX_JSON_BODY = 4096;

function parseJpegDims(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    while (i < buf.length && buf[i] === 0xff) i += 1;
    if (i >= buf.length) return null;
    const marker = buf[i]!;
    i += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > buf.length) return null;
    const segLen = buf.readUInt16BE(i);
    if (segLen < 2 || i + segLen > buf.length) return null;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 7) {
      const height = buf.readUInt16BE(i + 3);
      const width = buf.readUInt16BE(i + 5);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += segLen;
  }
  return null;
}

function parsePngDims(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 33) return null;
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width < 1 || height < 1 || width > 4096 || height > 4096) return null;
  if (!buf.includes(Buffer.from('IEND'))) return null;
  return { width, height };
}

function contentTypeFromMime(header: string | undefined): MediaKind | null {
  if (!header) return null;
  const base = header.split(';')[0]?.trim().toLowerCase();
  if (base === 'image/jpeg') return 'jpeg';
  if (base === 'image/png') return 'png';
  if (base === 'image/gif') return 'gif';
  return null;
}

function staticContentType(relPath: string): string {
  if (relPath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (relPath.endsWith('.js') || relPath.endsWith('.mjs')) return 'application/javascript; charset=utf-8';
  if (relPath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (relPath.endsWith('.svg')) return 'image/svg+xml';
  if (relPath.endsWith('.woff2')) return 'font/woff2';
  if (relPath.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

async function readBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer | 'too_large'> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) return 'too_large';
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

/**
 * Reproducible host-side HTTP mock server matching the VLUU M3 firmware REST
 * contract (docs/api-contract.md) and pre-compressed static SPA serving.
 */
export class MockVluuDeviceServer {
  readonly deviceId: string;
  readonly firmwareVersion: string;
  readonly budgetBytes: number;
  readonly staticDir?: string;
  readonly strictOrigin: boolean;
  readonly capabilities: DeviceCapabilities;
  readonly faults: MockDeviceFaults = {
    failNextGet503Count: 0,
    forceBusy: false,
    forceStorageError: false,
    truncateNextContentBytes: 0,
  };

  private server: http.Server | null = null;
  private baseUrl = '';
  private items: MockStoredItem[] = [];
  private activeId: string | null = null;
  private settings: DeviceSettings = { ...DEFAULT_SETTINGS };
  private playback: DevicePlaybackState = {
    asleep: false,
    paused: false,
    slideshowActive: false,
    currentGifFrame: 0,
    currentGifLoop: 0,
    gifFinished: false,
  };
  private seq = 0;
  private writeLock = false;
  private startedAt = Date.now();
  readonly requestLog: { method: string; url: string; status: number }[] = [];

  constructor(options: MockDeviceOptions = {}) {
    this.deviceId = options.deviceId ?? 'VLUU-M301';
    this.firmwareVersion = options.firmwareVersion ?? '0.3.0';
    this.budgetBytes = options.budgetBytes ?? MAX_TOTAL_BYTES;
    this.staticDir = options.staticDir;
    this.strictOrigin = options.strictOrigin ?? true;
    this.capabilities = {
      gpioMapVerified: false,
      backlightPwmVerified: false,
      batteryMonitorVerified: false,
      chargerVerified: false,
      psramAvailable: true,
      psramBytes: 2 * 1024 * 1024,
      flashBytes: 4 * 1024 * 1024,
      displayInitialized: true,
      storageMounted: true,
      wifiOnDemand: true,
      factoryResetSupported: true,
      ...options.capabilities,
    };
  }

  get url(): string {
    return this.baseUrl;
  }

  get storedItems(): readonly MockStoredItem[] {
    return this.items;
  }

  async start(port = 0, host = '127.0.0.1'): Promise<string> {
    if (this.server) return this.baseUrl;
    this.startedAt = Date.now();
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, host, () => resolve());
    });
    const addr = this.server.address() as AddressInfo;
    this.baseUrl = `http://${host}:${addr.port}`;
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    const closed = new Promise<void>((resolve) => srv.close(() => resolve()));
    srv.closeAllConnections();
    await closed;
  }

  seedMedia(item: {
    name: string;
    fileName: string;
    kind: MediaKind;
    width: number;
    height: number;
    bytes: Buffer;
    gif?: GifInfo;
  }): MockStoredItem {
    this.seq += 1;
    const id = `m_${String(this.seq).padStart(6, '0')}`;
    const now = Date.now();
    const record: MockStoredItem = {
      id,
      name: normalizeName(item.name),
      fileName: item.fileName,
      kind: item.kind,
      size: item.bytes.length,
      width: item.width,
      height: item.height,
      createdAt: now,
      updatedAt: now,
      bytes: Buffer.from(item.bytes),
      ...(item.gif ? { gif: { ...item.gif } } : {}),
    };
    this.items.push(record);
    if (!this.activeId) this.activeId = record.id;
    return record;
  }

  private usedBytes(): number {
    return this.items.reduce((sum, item) => sum + item.size, 0);
  }

  private wireMedia(item: MockStoredItem) {
    return {
      id: item.id,
      name: item.name,
      fileName: item.fileName,
      kind: item.kind,
      mimeType: MIME_BY_KIND[item.kind],
      size: item.size,
      width: item.width,
      height: item.height,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      ...(item.gif ? { gif: item.gif } : {}),
    };
  }

  private wireState() {
    this.playback.slideshowActive =
      this.settings.slideshowEnabled && !this.playback.asleep && !this.playback.paused && this.items.length >= 2;
    return {
      device: {
        id: this.deviceId,
        ssid: this.deviceId,
        firmwareVersion: this.firmwareVersion,
        apiVersion: 'v1',
        display: { width: DISPLAY_SIZE, height: DISPLAY_SIZE },
        storage: {
          totalBytes: this.budgetBytes,
          usedBytes: this.usedBytes(),
          maxItems: MAX_MEDIA_ITEMS,
          fsTotalBytes: 2_752_512,
          fsUsedBytes: this.usedBytes() + 213_057,
          webAssetsBytes: 213_057,
        },
        capabilities: this.capabilities,
      },
      settings: { ...this.settings },
      activeId: this.activeId,
      items: this.items.map((item) => this.wireMedia(item)),
      playback: { ...this.playback },
    };
  }

  private sendJson(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    status: number,
    payload: unknown,
    extraHeaders: Record<string, string> = {},
  ): void {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store',
      ...extraHeaders,
    });
    res.end(body);
    this.requestLog.push({ method: req.method ?? 'GET', url: req.url ?? '/', status });
  }

  private sendError(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    status: number,
    code: string,
    message: string,
  ): void {
    this.sendJson(req, res, status, { error: { code, message } });
  }

  private checkOriginGuard(req: http.IncomingMessage): string | null {
    if (!this.strictOrigin) return null;
    const host = req.headers.host;
    const origin = req.headers.origin;
    const secFetchSite = req.headers['sec-fetch-site'];
    if (origin && host && origin !== `http://${host}`) {
      return 'Cross-origin requests to the device API are blocked.';
    }
    if (typeof secFetchSite === 'string' && secFetchSite.toLowerCase() === 'cross-site') {
      return 'Cross-site requests to the device API are blocked.';
    }
    return null;
  }

  private serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
    if (!this.staticDir) {
      this.sendError(req, res, 404, 'not_found', 'Static dashboard directory not configured.');
      return;
    }
    if (pathname.includes('..') || pathname.includes('\\')) {
      this.sendError(req, res, 400, 'bad_request', 'Invalid path.');
      return;
    }
    const cleanRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const rawPath = path.join(this.staticDir, cleanRel);
    const gzPath = `${rawPath}.gz`;

    let chosenPath: string | null = null;
    let isGzip = false;
    let logicalRel = cleanRel;

    if (fs.existsSync(gzPath) && fs.statSync(gzPath).isFile()) {
      chosenPath = gzPath;
      isGzip = true;
    } else if (fs.existsSync(rawPath) && fs.statSync(rawPath).isFile()) {
      chosenPath = rawPath;
    } else if (!cleanRel.includes('.')) {
      const spaGz = path.join(this.staticDir, 'index.html.gz');
      const spaRaw = path.join(this.staticDir, 'index.html');
      if (fs.existsSync(spaGz)) {
        chosenPath = spaGz;
        isGzip = true;
        logicalRel = 'index.html';
      } else if (fs.existsSync(spaRaw)) {
        chosenPath = spaRaw;
        logicalRel = 'index.html';
      }
    }

    if (!chosenPath) {
      this.sendError(req, res, 404, 'not_found', 'Asset not found.');
      return;
    }

    const data = fs.readFileSync(chosenPath);
    const headers: Record<string, string> = {
      'Content-Type': staticContentType(logicalRel),
      'Content-Length': String(data.length),
      'Cache-Control': logicalRel.startsWith('assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    };
    if (isGzip) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    res.end(data);
    this.requestLog.push({ method: req.method ?? 'GET', url: req.url ?? '/', status: 200 });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    const parsedUrl = new URL(req.url ?? '/', this.baseUrl || 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;

    if (!pathname.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        this.sendError(req, res, 405, 'method_not_allowed', 'Method not allowed.');
        return;
      }
      this.serveStatic(req, res, pathname);
      return;
    }

    const originErr = this.checkOriginGuard(req);
    if (originErr) {
      this.sendError(req, res, 403, 'forbidden', originErr);
      return;
    }

    if (method === 'GET' && this.faults.failNextGet503Count > 0) {
      this.faults.failNextGet503Count -= 1;
      this.sendError(req, res, 503, 'unavailable', 'Subsystem temporarily unavailable.');
      return;
    }

    if (this.faults.forceStorageError && method !== 'GET') {
      this.sendError(req, res, 500, 'storage_error', 'Simulated LittleFS write error.');
      return;
    }

    // 1. GET /api/v1/health
    if (pathname === '/api/v1/health') {
      if (method !== 'GET') return this.sendError(req, res, 405, 'method_not_allowed', 'Use GET.');
      return this.sendJson(req, res, 200, {
        ok: true,
        uptimeMs: Date.now() - this.startedAt,
        wifiActive: true,
        storageMounted: this.capabilities.storageMounted,
      });
    }

    // 2. GET /api/v1/state
    if (pathname === '/api/v1/state') {
      if (method !== 'GET') return this.sendError(req, res, 405, 'method_not_allowed', 'Use GET.');
      return this.sendJson(req, res, 200, this.wireState());
    }

    // 3. GET /api/v1/storage
    if (pathname === '/api/v1/storage') {
      if (method !== 'GET') return this.sendError(req, res, 405, 'method_not_allowed', 'Use GET.');
      return this.sendJson(req, res, 200, this.wireState().device.storage);
    }

    // 4. GET / PATCH /api/v1/settings
    if (pathname === '/api/v1/settings') {
      if (method === 'GET') return this.sendJson(req, res, 200, this.settings);
      if (method !== 'PATCH') return this.sendError(req, res, 405, 'method_not_allowed', 'Use GET or PATCH.');
      const raw = await readBody(req, MAX_JSON_BODY);
      if (raw === 'too_large') {
        return this.sendError(req, res, 413, 'payload_too_large', 'JSON body exceeds 4 KiB.');
      }
      let patch: Record<string, unknown>;
      try {
        patch = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      } catch {
        return this.sendError(req, res, 400, 'bad_request', 'Malformed JSON.');
      }
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return this.sendError(req, res, 400, 'invalid_settings', 'Settings body must be an object.');
      }
      const allowed = new Set(['brightness', 'sleepTimeoutSec', 'slideshowEnabled', 'slideshowIntervalSec']);
      const keys = Object.keys(patch);
      if (keys.length === 0) {
        return this.sendError(req, res, 400, 'invalid_settings', 'No settings were provided.');
      }
      const next = { ...this.settings };
      for (const key of keys) {
        if (!allowed.has(key)) {
          return this.sendError(req, res, 400, 'invalid_settings', `Unknown setting: ${key}`);
        }
        const val = patch[key];
        if (key === 'brightness') {
          if (typeof val !== 'number' || !Number.isInteger(val) || val < MIN_BRIGHTNESS || val > MAX_BRIGHTNESS) {
            return this.sendError(req, res, 400, 'invalid_settings', 'Brightness must be integer 20-100.');
          }
          next.brightness = val;
        } else if (key === 'sleepTimeoutSec') {
          if (typeof val !== 'number' || !(SLEEP_VALUES as readonly number[]).includes(val)) {
            return this.sendError(req, res, 400, 'invalid_settings', 'Invalid sleepTimeoutSec.');
          }
          next.sleepTimeoutSec = val as DeviceSettings['sleepTimeoutSec'];
        } else if (key === 'slideshowEnabled') {
          if (typeof val !== 'boolean') {
            return this.sendError(req, res, 400, 'invalid_settings', 'slideshowEnabled must be boolean.');
          }
          if (val && this.items.length < 2) {
            return this.sendError(req, res, 400, 'invalid_settings', 'Need at least 2 items for slideshow.');
          }
          next.slideshowEnabled = val;
        } else if (key === 'slideshowIntervalSec') {
          if (typeof val !== 'number' || !(SLIDESHOW_OPTIONS as readonly number[]).includes(val)) {
            return this.sendError(req, res, 400, 'invalid_settings', 'Invalid slideshowIntervalSec.');
          }
          next.slideshowIntervalSec = val as DeviceSettings['slideshowIntervalSec'];
        }
      }
      this.settings = next;
      return this.sendJson(req, res, 200, this.settings);
    }

    // 5. PUT /api/v1/active
    if (pathname === '/api/v1/active') {
      if (method !== 'PUT') return this.sendError(req, res, 405, 'method_not_allowed', 'Use PUT.');
      const raw = await readBody(req, MAX_JSON_BODY);
      if (raw === 'too_large') return this.sendError(req, res, 413, 'payload_too_large', 'JSON too large.');
      let body: { mediaId?: string | null };
      try {
        body = JSON.parse(raw.toString('utf8')) as { mediaId?: string | null };
      } catch {
        return this.sendError(req, res, 400, 'bad_request', 'Malformed JSON.');
      }
      if (!('mediaId' in body)) return this.sendError(req, res, 400, 'bad_request', 'Missing mediaId.');
      if (body.mediaId === null) {
        if (this.items.length > 0) {
          return this.sendError(req, res, 400, 'invalid_media', 'Library is not empty.');
        }
        this.activeId = null;
        return this.sendJson(req, res, 200, { activeId: null });
      }
      if (typeof body.mediaId !== 'string' || !this.items.some((i) => i.id === body.mediaId)) {
        return this.sendError(req, res, 404, 'not_found', 'Media item not found.');
      }
      this.activeId = body.mediaId;
      return this.sendJson(req, res, 200, { activeId: this.activeId });
    }

    // 6. GET / POST /api/v1/playback
    if (pathname === '/api/v1/playback') {
      if (method === 'GET') return this.sendJson(req, res, 200, this.wireState().playback);
      if (method !== 'POST') return this.sendError(req, res, 405, 'method_not_allowed', 'Use GET or POST.');
      const raw = await readBody(req, MAX_JSON_BODY);
      if (raw === 'too_large') return this.sendError(req, res, 413, 'payload_too_large', 'JSON too large.');
      let body: { action?: PlaybackAction };
      try {
        body = JSON.parse(raw.toString('utf8')) as { action?: PlaybackAction };
      } catch {
        return this.sendError(req, res, 400, 'bad_request', 'Malformed JSON.');
      }
      const action = body.action;
      if (action === 'play') this.playback.paused = false;
      else if (action === 'pause') this.playback.paused = true;
      else if (action === 'toggle_pause') this.playback.paused = !this.playback.paused;
      else if (action === 'wake') this.playback.asleep = false;
      else if (action === 'sleep') this.playback.asleep = true;
      else if (action === 'next' || action === 'prev') {
        if (this.items.length > 1) {
          const idx = Math.max(0, this.items.findIndex((i) => i.id === this.activeId));
          const delta = action === 'next' ? 1 : -1;
          const next = this.items[(idx + delta + this.items.length) % this.items.length]!;
          this.activeId = next.id;
        }
      } else {
        return this.sendError(req, res, 400, 'bad_request', 'Unknown playback action.');
      }
      return this.sendJson(req, res, 200, {
        activeId: this.activeId,
        playback: this.wireState().playback,
      });
    }

    // 7. POST /api/v1/factory-reset
    if (pathname === '/api/v1/factory-reset') {
      if (method !== 'POST') return this.sendError(req, res, 405, 'method_not_allowed', 'Use POST.');
      const raw = await readBody(req, MAX_JSON_BODY);
      if (raw === 'too_large') return this.sendError(req, res, 413, 'payload_too_large', 'JSON too large.');
      let body: { confirm?: string };
      try {
        body = JSON.parse(raw.toString('utf8')) as { confirm?: string };
      } catch {
        return this.sendError(req, res, 400, 'bad_request', 'Malformed JSON.');
      }
      if (body.confirm !== FACTORY_RESET_TOKEN) {
        return this.sendError(
          req,
          res,
          400,
          'bad_request',
          `Factory reset requires explicit confirmation token "${FACTORY_RESET_TOKEN}".`,
        );
      }
      this.items = [];
      this.activeId = null;
      this.settings = { ...DEFAULT_SETTINGS };
      this.playback.paused = false;
      this.playback.asleep = false;
      return this.sendJson(req, res, 200, { ok: true, reset: true });
    }

    // 8. PUT /api/v1/media/order
    if (pathname === '/api/v1/media/order') {
      if (method !== 'PUT') return this.sendError(req, res, 405, 'method_not_allowed', 'Use PUT.');
      const raw = await readBody(req, MAX_JSON_BODY);
      if (raw === 'too_large') return this.sendError(req, res, 413, 'payload_too_large', 'JSON too large.');
      let body: { ids?: unknown };
      try {
        body = JSON.parse(raw.toString('utf8')) as { ids?: unknown };
      } catch {
        return this.sendError(req, res, 400, 'bad_request', 'Malformed JSON.');
      }
      if (!Array.isArray(body.ids) || !body.ids.every((x) => typeof x === 'string')) {
        return this.sendError(req, res, 400, 'invalid_order', 'ids must be a string array.');
      }
      const ids = body.ids as string[];
      const map = new Map(this.items.map((item) => [item.id, item]));
      if (ids.length !== this.items.length || new Set(ids).size !== this.items.length || !ids.every((id) => map.has(id))) {
        return this.sendError(req, res, 400, 'invalid_order', 'Order is not an exact permutation.');
      }
      this.items = ids.map((id) => map.get(id)!);
      return this.sendJson(req, res, 200, { ids });
    }

    // 9. GET / POST /api/v1/media
    if (pathname === '/api/v1/media') {
      if (method === 'GET') {
        return this.sendJson(req, res, 200, {
          activeId: this.activeId,
          items: this.items.map((item) => this.wireMedia(item)),
        });
      }
      if (method !== 'POST') return this.sendError(req, res, 405, 'method_not_allowed', 'Use GET or POST.');
      if (this.writeLock || this.faults.forceBusy) {
        return this.sendError(req, res, 409, 'busy', 'Another content write is in progress.');
      }
      this.writeLock = true;
      try {
        const expectedKind = contentTypeFromMime(req.headers['content-type']);
        if (!expectedKind) {
          return this.sendError(req, res, 415, 'unsupported_media_type', 'Use image/jpeg, image/png, or image/gif.');
        }
        const contentLen = Number(req.headers['content-length']);
        if (Number.isFinite(contentLen) && contentLen > MAX_FILE_BYTES) {
          return this.sendError(req, res, 413, 'payload_too_large', 'File exceeds 512 KiB limit.');
        }
        if (this.items.length >= MAX_MEDIA_ITEMS) {
          return this.sendError(req, res, 409, 'library_full', '24-item library limit reached.');
        }
        const body = await readBody(req, MAX_FILE_BYTES);
        if (body === 'too_large') {
          return this.sendError(req, res, 413, 'payload_too_large', 'File exceeds 512 KiB limit.');
        }
        if (body.length === 0) {
          return this.sendError(req, res, 400, 'invalid_media', 'Empty media body.');
        }
        if (this.usedBytes() + body.length > this.budgetBytes) {
          return this.sendError(req, res, 409, 'quota_exceeded', 'Not enough device storage.');
        }
        const validated = this.validateMediaBytes(body, expectedKind);
        if ('error' in validated) {
          return this.sendError(req, res, 400, 'invalid_media', validated.error);
        }

        this.seq += 1;
        const id = `m_${String(this.seq).padStart(6, '0')}`;
        const rawFilename = parsedUrl.searchParams.get('filename') ?? `${id}.${EXTENSION_BY_KIND[expectedKind]}`;
        const rawName = parsedUrl.searchParams.get('name');
        const name = rawName ? normalizeName(rawName) : nameFromFileName(rawFilename);
        const now = Date.now();
        const record: MockStoredItem = {
          id,
          name,
          fileName: rawFilename.trim() || `${id}.${EXTENSION_BY_KIND[expectedKind]}`,
          kind: expectedKind,
          size: body.length,
          width: validated.width,
          height: validated.height,
          createdAt: now,
          updatedAt: now,
          bytes: body,
          ...(validated.gif ? { gif: validated.gif } : {}),
        };
        this.items.push(record);
        if (!this.activeId) this.activeId = record.id;
        return this.sendJson(req, res, 201, this.wireMedia(record), {
          Location: `/api/v1/media/${id}/content`,
        });
      } finally {
        this.writeLock = false;
      }
    }

    // 10. /api/v1/media/{id} and /api/v1/media/{id}/content
    const contentMatch = /^\/api\/v1\/media\/([A-Za-z0-9_-]{1,40})\/content$/.exec(pathname);
    if (contentMatch) {
      const id = contentMatch[1]!;
      const idx = this.items.findIndex((i) => i.id === id);
      if (method === 'GET') {
        if (idx < 0) return this.sendError(req, res, 404, 'not_found', 'Media item not found.');
        const item = this.items[idx]!;
        let payload = item.bytes;
        if (this.faults.truncateNextContentBytes > 0) {
          payload = payload.subarray(0, Math.max(0, payload.length - this.faults.truncateNextContentBytes));
          this.faults.truncateNextContentBytes = 0;
        }
        res.writeHead(200, {
          'Content-Type': MIME_BY_KIND[item.kind],
          'Content-Length': String(payload.length),
          'Cache-Control': 'no-store',
        });
        res.end(payload);
        this.requestLog.push({ method, url: req.url ?? '/', status: 200 });
        return;
      }
      if (method === 'PUT') {
        if (this.writeLock || this.faults.forceBusy) {
          return this.sendError(req, res, 409, 'busy', 'Another content write is in progress.');
        }
        if (idx < 0) return this.sendError(req, res, 404, 'not_found', 'Media item not found.');
        this.writeLock = true;
        try {
          const expectedKind = contentTypeFromMime(req.headers['content-type']);
          if (!expectedKind) {
            return this.sendError(req, res, 415, 'unsupported_media_type', 'Unsupported media type.');
          }
          const body = await readBody(req, MAX_FILE_BYTES);
          if (body === 'too_large') {
            return this.sendError(req, res, 413, 'payload_too_large', 'File exceeds 512 KiB limit.');
          }
          if (body.length === 0) {
            return this.sendError(req, res, 400, 'invalid_media', 'Empty media body.');
          }
          const old = this.items[idx]!;
          if (this.usedBytes() - old.size + body.length > this.budgetBytes) {
            return this.sendError(req, res, 409, 'quota_exceeded', 'Not enough device storage.');
          }
          const validated = this.validateMediaBytes(body, expectedKind);
          if ('error' in validated) {
            return this.sendError(req, res, 400, 'invalid_media', validated.error);
          }
          const rawName = parsedUrl.searchParams.get('name');
          const updated: MockStoredItem = {
            ...old,
            name: rawName ? normalizeName(rawName) : old.name,
            kind: expectedKind,
            size: body.length,
            width: validated.width,
            height: validated.height,
            updatedAt: Date.now() + 1,
            bytes: body,
            ...(validated.gif ? { gif: validated.gif } : {}),
          };
          if (!validated.gif) delete updated.gif;
          this.items[idx] = updated;
          return this.sendJson(req, res, 200, this.wireMedia(updated));
        } finally {
          this.writeLock = false;
        }
      }
      return this.sendError(req, res, 405, 'method_not_allowed', 'Use GET or PUT.');
    }

    const itemMatch = /^\/api\/v1\/media\/([A-Za-z0-9_-]{1,40})$/.exec(pathname);
    if (itemMatch) {
      const id = itemMatch[1]!;
      const idx = this.items.findIndex((i) => i.id === id);
      if (idx < 0) return this.sendError(req, res, 404, 'not_found', 'Media item not found.');

      if (method === 'PATCH') {
        const raw = await readBody(req, MAX_JSON_BODY);
        if (raw === 'too_large') return this.sendError(req, res, 413, 'payload_too_large', 'JSON too large.');
        let body: { name?: unknown };
        try {
          body = JSON.parse(raw.toString('utf8')) as { name?: unknown };
        } catch {
          return this.sendError(req, res, 400, 'bad_request', 'Malformed JSON.');
        }
        if (typeof body.name !== 'string') {
          return this.sendError(req, res, 400, 'invalid_name', 'Name must be a string.');
        }
        const collapsed = body.name.replace(/\s+/g, ' ').trim();
        if (collapsed.length === 0 || collapsed.length > MAX_NAME_LENGTH) {
          return this.sendError(req, res, 400, 'invalid_name', 'Name must be 1-40 characters.');
        }
        const item = this.items[idx]!;
        item.name = normalizeName(collapsed);
        item.updatedAt = Date.now() + 1;
        return this.sendJson(req, res, 200, this.wireMedia(item));
      }

      if (method === 'DELETE') {
        const deletingActive = this.activeId === id;
        const nextActive = deletingActive
          ? (this.items[idx + 1]?.id ?? this.items[idx - 1]?.id ?? null)
          : this.activeId;
        this.items.splice(idx, 1);
        this.activeId = nextActive;
        if (this.items.length < 2) this.settings.slideshowEnabled = false;
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        res.end();
        this.requestLog.push({ method, url: req.url ?? '/', status: 204 });
        return;
      }

      return this.sendError(req, res, 405, 'method_not_allowed', 'Use PATCH or DELETE.');
    }

    return this.sendError(req, res, 404, 'not_found', 'Unknown API route.');
  }

  private validateMediaBytes(
    buf: Buffer,
    expectedKind: MediaKind,
  ): { width: number; height: number; gif?: GifInfo } | { error: string } {
    const detected = detectMediaKind(new Uint8Array(buf.subarray(0, 16)));
    if (detected !== expectedKind) {
      return { error: 'File signature does not match Content-Type.' };
    }
    if (expectedKind === 'gif') {
      try {
        const parsed = parseGif(new Uint8Array(buf));
        return {
          width: parsed.width,
          height: parsed.height,
          gif: {
            frameCount: parsed.frameCount,
            durationMs: parsed.durationMs,
            loopCount: parsed.loopCount,
          },
        };
      } catch (err) {
        return { error: err instanceof Error ? err.message : 'Invalid GIF structure.' };
      }
    }
    if (expectedKind === 'jpeg') {
      const dims = parseJpegDims(buf);
      return dims ?? { error: 'Invalid JPEG structure or dimensions.' };
    }
    const dims = parsePngDims(buf);
    return dims ?? { error: 'Invalid PNG structure or dimensions.' };
  }
}
