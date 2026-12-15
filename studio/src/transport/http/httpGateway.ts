import { DISPLAY_SIZE, MIME_BY_KIND, TARGET_AP_ADDRESS } from '../../domain/constants';
import type {
  DeviceSettings,
  GifInfo,
  MediaItem,
  MediaKind,
  MediaMimeType,
  NewMediaInput,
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
  storage: { totalBytes: number; usedBytes: number; maxItems: number };
}

interface WireState {
  device: WireDevice;
  settings: DeviceSettings;
  activeId: string | null;
  items: WireMedia[];
}

interface WireErrorBody {
  error?: { code?: string; message?: string };
}

const WIRE_ERROR_MAP: Record<string, GatewayErrorCode> = {
  bad_request: 'invalid',
  invalid_media: 'invalid',
  invalid_name: 'invalid',
  invalid_order: 'invalid',
  invalid_settings: 'invalid',
  not_found: 'not_found',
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

/**
 * Real-device transport implementing docs/api-contract.md.
 *
 * NOT BOUND IN M1. Kept compiling and isolated so M3 can switch the app to the
 * HTTP gateway without touching pages or domain logic. Every mutation performs
 * a full state refresh in v1 (small libraries on a local AP).
 */
export class HttpGateway implements VluuGateway {
  readonly kind = 'device' as const;

  private readonly baseUrl: string;
  private readonly targetAddress: string;
  private snapshot: StudioSnapshot | null = null;
  private initPromise: Promise<StudioSnapshot> | null = null;
  private revision = 0;
  private readonly listeners = new Set<GatewayListener>();

  constructor(baseUrl: string = `http://${TARGET_AP_ADDRESS}`) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.targetAddress = deriveTargetAddress(this.baseUrl);
  }

  init(): Promise<StudioSnapshot> {
    if (this.snapshot) return Promise.resolve(this.snapshot);
    if (!this.initPromise) {
      this.initPromise = this.refresh().catch((error: unknown) => {
        this.initPromise = null;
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
    await this.request(`/media?${query.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': MIME_BY_KIND[input.kind] },
      body: input.blob,
    }, CONTENT_TIMEOUT_MS);
    return this.refresh();
  }

  async replaceMedia(id: string, input: ReplaceMediaInput): Promise<StudioSnapshot> {
    await this.request(`/media/${encodeURIComponent(id)}/content`, {
      method: 'PUT',
      headers: { 'Content-Type': MIME_BY_KIND[input.kind] },
      body: input.blob,
    }, CONTENT_TIMEOUT_MS);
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

  async reset(): Promise<StudioSnapshot> {
    throw new GatewayError('unsupported', 'Reset simulator is not available over the device API.');
  }

  private async refresh(): Promise<StudioSnapshot> {
    const state = await this.request<WireState>('/state', { method: 'GET' });

    const media: MediaItem[] = [];
    for (const wire of state.items) {
      const blob = await this.fetchContent(wire.id);
      if (blob.size !== wire.size) {
        throw new GatewayError(
          'protocol',
          `Media "${wire.name}" changed size while reading from the device.`,
        );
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
        storage: state.device.storage,
      },
      media,
      activeId: state.activeId,
      settings: { ...state.settings },
      revision: this.revision,
    };
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener(snapshot);
    return snapshot;
  }

  private async fetchContent(id: string): Promise<Blob> {
    const response = await this.fetchRaw(
      `/media/${encodeURIComponent(id)}/content`,
      { method: 'GET' },
      CONTENT_TIMEOUT_MS,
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
  ): Promise<T> {
    const response = await this.fetchRaw(path, init, timeoutMs);
    if (!expectJson) return undefined as T;
    try {
      return (await response.json()) as T;
    } catch (cause) {
      throw new GatewayError('protocol', 'The device returned an unreadable response.', { cause });
    }
  }

  private async fetchRaw(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${API_PREFIX}${path}`, {
        ...init,
        headers,
        signal: controller.signal,
        cache: 'no-store',
      });
    } catch (cause) {
      throw new GatewayError(
        'unavailable',
        'Could not reach the VLUU device. Make sure its Wi-Fi AP is active and try again.',
        { cause },
      );
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      let code: GatewayErrorCode = 'protocol';
      let message = `Device request failed (${response.status}).`;
      try {
        const body = (await response.json()) as WireErrorBody;
        if (body.error?.message) message = body.error.message;
        code = mapWireError(body.error?.code);
      } catch {
        // Non-JSON error body; keep the status-based fallback message.
      }
      throw new GatewayError(code, message);
    }

    return response;
  }
}
