import { DISPLAY_SIZE, MIME_BY_KIND, TARGET_AP_ADDRESS } from '../../domain/constants';
import type {
  ConnectionStatus,
  DeviceCapabilities,
  DeviceHealth,
  DevicePlaybackState,
  DeviceSettings,
  GifInfo,
  MediaItem,
  MediaKind,
  MediaMimeType,
  NewMediaInput,
  PlaybackAction,
  ReplaceMediaInput,
  StudioSnapshot,
} from '../../domain/types';
import {
  GatewayError,
  type GatewayErrorCode,
  type GatewayListener,
  type VluuGateway,
} from '../types';

const API_PREFIX = '/api/v1';
const CONTROL_TIMEOUT_MS = 5_000;
const CONTENT_TIMEOUT_MS = 15_000;

interface WireMedia {
  id: string;
  name: string;
  fileName: string;
  kind: MediaKind;
  mimeType: MediaMimeType;
  size: number;
  width: number;
  height: number;
  createdAt: number;
  updatedAt: number;
  gif?: GifInfo;
}

interface WireDevice {
  id: string;
  ssid: string;
  firmwareVersion: string;
  apiVersion: string;
  display: { width: number; height: number };
  storage: {
    totalBytes: number;
    usedBytes: number;
    maxItems: number;
    fsTotalBytes?: number;
    fsUsedBytes?: number;
    webAssetsBytes?: number;
  };
  capabilities?: DeviceCapabilities;
}

interface WireState {
  device: WireDevice;
  settings: DeviceSettings;
  activeId: string | null;
  items: WireMedia[];
  playback?: DevicePlaybackState;
}

interface WireErrorBody {
  error?: { code?: string; message?: string };
}

interface CachedBlob {
  size: number;
  updatedAt: number;
  kind: MediaKind;
  blob: Blob;
}

export interface HttpGatewayOptions {
  baseUrl?: string;
  fetchFn?: typeof fetch;
  useXhrForUploadProgress?: boolean;
}

const WIRE_ERROR_MAP: Record<string, GatewayErrorCode> = {
  bad_request: 'invalid',
  invalid_media: 'invalid',
  invalid_name: 'invalid',
  invalid_order: 'invalid',
  invalid_settings: 'invalid',
  forbidden: 'forbidden',
  not_found: 'not_found',
  method_not_allowed: 'protocol',
  quota_exceeded: 'quota',
  library_full: 'library_full',
  busy: 'busy',
  payload_too_large: 'invalid',
  unsupported_media_type: 'invalid',
  storage_error: 'storage',
  unavailable: 'unavailable',
  unsupported: 'unsupported',
};

function mapWireError(code: string | undefined): GatewayErrorCode {
  if (!code) return 'protocol';
  return WIRE_ERROR_MAP[code] ?? 'protocol';
}

function deriveTargetAddress(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return TARGET_AP_ADDRESS;
  }
}

function parseWireErrorFromText(status: number, text: string): GatewayError {
  let code: GatewayErrorCode = status === 403 ? 'forbidden' : 'protocol';
  let message = `Device request failed (${status}).`;
  try {
    const body = JSON.parse(text) as WireErrorBody;
    if (body.error?.message) message = body.error.message;
    code = mapWireError(body.error?.code);
  } catch {
    // Non-JSON error body; keep the status-based fallback message.
  }
  return new GatewayError(code, message);
}

/**
 * Real-device HTTP transport implementing docs/api-contract.md against
 * http://192.168.4.1/api/v1 (or a host-side mock server for testing).
 *
 * - Safe GET requests retry once on transient network/503 errors.
 * - Mutations (POST/PUT/PATCH/DELETE) are never auto-retried.
 * - Media blobs are cached by (id, size, updatedAt, kind) across refreshes
 *   to avoid redundant transfers over the ESP32 local AP.
 * - Supports upload progress reporting via XMLHttpRequest when requested.
 */
export class HttpGateway implements VluuGateway {
  readonly kind = 'device' as const;

  private readonly baseUrl: string;
  private readonly targetAddress: string;
  private readonly fetchFn: typeof fetch;
  private readonly useXhrForUploadProgress: boolean;
  private snapshot: StudioSnapshot | null = null;
  private initPromise: Promise<StudioSnapshot> | null = null;
  private revision = 0;
  private connectionStatus: ConnectionStatus = 'connecting';
  private readonly blobCache = new Map<string, CachedBlob>();
  private readonly listeners = new Set<GatewayListener>();

  constructor(baseUrlOrOptions: string | HttpGatewayOptions = `http://${TARGET_AP_ADDRESS}`) {
    const options: HttpGatewayOptions =
      typeof baseUrlOrOptions === 'string' ? { baseUrl: baseUrlOrOptions } : baseUrlOrOptions;
    const rawBase = options.baseUrl ?? `http://${TARGET_AP_ADDRESS}`;
    this.baseUrl = rawBase.replace(/\/+$/, '');
    this.targetAddress = deriveTargetAddress(this.baseUrl);
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.useXhrForUploadProgress = options.useXhrForUploadProgress ?? options.fetchFn === undefined;
  }

  getConnectionStatus(): ConnectionStatus {
    return this.connectionStatus;
  }

  async checkHealth(): Promise<DeviceHealth> {
    const health = await this.request<DeviceHealth>('/health', { method: 'GET' }, CONTROL_TIMEOUT_MS, true, true);
    this.connectionStatus = health.ok ? 'connected' : 'error';
    return health;
  }

  init(): Promise<StudioSnapshot> {
    if (this.snapshot) return Promise.resolve(this.snapshot);
    if (!this.initPromise) {
      this.connectionStatus = 'connecting';
      this.initPromise = this.refresh().catch((error: unknown) => {
        this.initPromise = null;
        this.connectionStatus =
          error instanceof GatewayError && error.code === 'unavailable' ? 'disconnected' : 'error';
        throw error;
      });
    }
    return this.initPromise;
  }

  getSnapshot(): StudioSnapshot {
    if (!this.snapshot) {
      throw new GatewayError('unavailable', 'Not connected to a VLUU device.');
    }
    return this.snapshot;
  }

  subscribe(listener: GatewayListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async addMedia(input: NewMediaInput): Promise<StudioSnapshot> {
    const query = new URLSearchParams({ name: input.name, filename: input.fileName });
    await this.uploadBinary(
      'POST',
      `/media?${query.toString()}`,
      MIME_BY_KIND[input.kind],
      input.blob,
      input.onProgress,
    );
    return this.refresh();
  }

  async replaceMedia(id: string, input: ReplaceMediaInput): Promise<StudioSnapshot> {
    await this.uploadBinary(
      'PUT',
      `/media/${encodeURIComponent(id)}/content`,
      MIME_BY_KIND[input.kind],
      input.blob,
      input.onProgress,
    );
    this.blobCache.delete(id);
    return this.refresh();
  }

  async renameMedia(id: string, name: string): Promise<StudioSnapshot> {
    await this.request(`/media/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ name }),
    });
    return this.refresh();
  }

  async deleteMedia(id: string): Promise<StudioSnapshot> {
    await this.request(`/media/${encodeURIComponent(id)}`, { method: 'DELETE' }, CONTROL_TIMEOUT_MS, false);
    this.blobCache.delete(id);
    return this.refresh();
  }

  async reorderMedia(orderedIds: string[]): Promise<StudioSnapshot> {
    await this.request('/media/order', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ ids: orderedIds }),
    });
    return this.refresh();
  }

  async setActiveMedia(id: string | null): Promise<StudioSnapshot> {
    await this.request('/active', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ mediaId: id }),
    });
    return this.refresh();
  }

  async updateSettings(patch: Partial<DeviceSettings>): Promise<StudioSnapshot> {
    await this.request('/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(patch),
    });
    return this.refresh();
  }

  async controlPlayback(action: PlaybackAction): Promise<StudioSnapshot> {
    await this.request('/playback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ action }),
    });
    return this.refresh();
  }

  async factoryReset(confirmationToken: string): Promise<StudioSnapshot> {
    await this.request('/factory-reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ confirm: confirmationToken }),
    });
    this.blobCache.clear();
    return this.refresh();
  }

  async reset(): Promise<StudioSnapshot> {
    throw new GatewayError('unsupported', 'Reset simulator is not available over the device API.');
  }

  private async refresh(): Promise<StudioSnapshot> {
    const state = await this.request<WireState>('/state', { method: 'GET' }, CONTROL_TIMEOUT_MS, true, true);
    const liveIds = new Set(state.items.map((item) => item.id));
    for (const cachedId of this.blobCache.keys()) {
      if (!liveIds.has(cachedId)) this.blobCache.delete(cachedId);
    }

    const media: MediaItem[] = [];
    for (const wire of state.items) {
      const cached = this.blobCache.get(wire.id);
      let blob: Blob;
      if (
        cached &&
        cached.size === wire.size &&
        cached.updatedAt === wire.updatedAt &&
        cached.kind === wire.kind
      ) {
        blob = cached.blob;
      } else {
        blob = await this.fetchContent(wire.id);
        if (blob.size !== wire.size) {
          throw new GatewayError(
            'protocol',
            `Media "${wire.name}" changed size while reading from the device.`,
          );
        }
        this.blobCache.set(wire.id, {
          size: wire.size,
          updatedAt: wire.updatedAt,
          kind: wire.kind,
          blob,
        });
      }

      const item: MediaItem = {
        id: wire.id,
        name: wire.name,
        fileName: wire.fileName,
        kind: wire.kind,
        mimeType: MIME_BY_KIND[wire.kind] ?? wire.mimeType,
        size: wire.size,
        width: wire.width,
        height: wire.height,
        createdAt: wire.createdAt,
        updatedAt: wire.updatedAt,
        blob,
      };
      if (wire.gif) item.gif = { ...wire.gif };
      media.push(item);
    }

    this.revision += 1;
    this.connectionStatus = 'connected';
    const snapshot: StudioSnapshot = {
      device: {
        id: state.device.id,
        ssid: state.device.ssid,
        targetAddress: this.targetAddress,
        firmwareVersion: state.device.firmwareVersion,
        transport: 'device',
        display: {
          width: state.device.display.width ?? DISPLAY_SIZE,
          height: state.device.display.height ?? DISPLAY_SIZE,
        },
        storage: { ...state.device.storage },
        ...(state.device.capabilities ? { capabilities: { ...state.device.capabilities } } : {}),
      },
      media,
      activeId: state.activeId,
      settings: { ...state.settings },
      ...(state.playback ? { playback: { ...state.playback } } : {}),
      revision: this.revision,
    };
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener(snapshot);
    return snapshot;
  }

  private async uploadBinary(
    method: 'POST' | 'PUT',
    path: string,
    contentType: string,
    blob: Blob,
    onProgress?: (loaded: number, total: number) => void,
  ): Promise<void> {
    if (onProgress && this.useXhrForUploadProgress && typeof XMLHttpRequest !== 'undefined') {
      await this.uploadWithXhr(method, path, contentType, blob, onProgress);
      return;
    }

    onProgress?.(0, blob.size);
    const body = await blob.arrayBuffer();
    await this.request(
      path,
      {
        method,
        headers: { 'Content-Type': contentType },
        body,
      },
      CONTENT_TIMEOUT_MS,
      true,
      false,
    );
    onProgress?.(blob.size, blob.size);
  }

  private uploadWithXhr(
    method: 'POST' | 'PUT',
    path: string,
    contentType: string,
    blob: Blob,
    onProgress: (loaded: number, total: number) => void,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, `${this.baseUrl}${API_PREFIX}${path}`);
      xhr.timeout = CONTENT_TIMEOUT_MS;
      xhr.setRequestHeader('Content-Type', contentType);
      xhr.setRequestHeader('Accept', 'application/json');

      xhr.upload.onprogress = (event) => {
        const total = event.lengthComputable && event.total > 0 ? event.total : blob.size;
        onProgress(Math.min(event.loaded, total), total);
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress(blob.size, blob.size);
          this.connectionStatus = 'connected';
          resolve();
        } else {
          reject(parseWireErrorFromText(xhr.status, xhr.responseText ?? ''));
        }
      };

      xhr.onerror = () => {
        this.connectionStatus = 'disconnected';
        reject(
          new GatewayError(
            'unavailable',
            'Could not reach the VLUU device during upload. Check the Wi-Fi AP connection.',
          ),
        );
      };

      xhr.ontimeout = () => {
        this.connectionStatus = 'disconnected';
        reject(new GatewayError('unavailable', 'Upload timed out while communicating with the VLUU device.'));
      };

      xhr.send(blob);
    });
  }

  private async fetchContent(id: string): Promise<Blob> {
    const response = await this.fetchRaw(
      `/media/${encodeURIComponent(id)}/content`,
      { method: 'GET' },
      CONTENT_TIMEOUT_MS,
      true,
    );
    try {
      return await response.blob();
    } catch (cause) {
      throw new GatewayError('protocol', 'The device returned unreadable media content.', { cause });
    }
  }

  private async request<T = unknown>(
    path: string,
    init: RequestInit,
    timeoutMs: number = CONTROL_TIMEOUT_MS,
    expectJson = true,
    allowRetry = false,
  ): Promise<T> {
    const response = await this.fetchRaw(path, init, timeoutMs, allowRetry);
    if (!expectJson) return undefined as T;
    try {
      return (await response.json()) as T;
    } catch (cause) {
      throw new GatewayError('protocol', 'The device returned an unreadable response.', { cause });
    }
  }

  private async fetchRaw(
    path: string,
    init: RequestInit,
    timeoutMs: number,
    allowRetry: boolean,
  ): Promise<Response> {
    const maxAttempts = allowRetry ? 2 : 1;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const headers = new Headers(init.headers);
      if (!headers.has('Accept')) headers.set('Accept', 'application/json');

      let response: Response;
      try {
        response = await this.fetchFn(`${this.baseUrl}${API_PREFIX}${path}`, {
          ...init,
          headers,
          signal: controller.signal,
          cache: 'no-store',
        });
      } catch (cause) {
        lastError = new GatewayError(
          'unavailable',
          'Could not reach the VLUU device. Make sure its Wi-Fi AP is active and try again.',
          { cause },
        );
        if (attempt < maxAttempts) continue;
        this.connectionStatus = 'disconnected';
        throw lastError;
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        let text = '';
        try {
          text = await response.text();
        } catch {
          // Ignore body read error.
        }
        const error = parseWireErrorFromText(response.status, text);
        if (attempt < maxAttempts && response.status === 503) {
          lastError = error;
          continue;
        }
        throw error;
      }

      return response;
    }

    throw lastError instanceof Error
      ? lastError
      : new GatewayError('unavailable', 'Could not reach the VLUU device.');
  }
}
