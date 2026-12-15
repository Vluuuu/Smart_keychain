import {
  AP_PREFIX,
  DEFAULT_SETTINGS,
  DISPLAY_SIZE,
  EXTENSION_BY_KIND,
  FIRMWARE_VERSION,
  MAX_BRIGHTNESS,
  MAX_FILE_BYTES,
  MAX_MEDIA_DIMENSION,
  MAX_MEDIA_ITEMS,
  MAX_NAME_LENGTH,
  MEDIA_KINDS,
  MIN_BRIGHTNESS,
  MIME_BY_KIND,
  SIMULATOR_STORAGE_BYTES,
  SLEEP_VALUES,
  SLIDESHOW_OPTIONS,
  TARGET_AP_ADDRESS,
} from '../../domain/constants';
import { formatMegabytes } from '../../domain/format';
import type {
  DeviceSettings,
  GifInfo,
  MediaItem,
  MediaKind,
  MediaMetadata,
  NewMediaInput,
  PersistedSimulatorState,
  ReplaceMediaInput,
  StudioSnapshot,
} from '../../domain/types';
import { normalizeName } from '../../domain/validation';
import {
  GatewayError,
  type GatewayListener,
  type VluuGateway,
} from '../types';
import { loadDemoAssets, type SeedAsset, type SeedLoader } from './demoMedia';
import {
  createDefaultSimulatorStore,
  type SimulatorStore,
} from './simulatorStore';

const MEDIA_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
const DEVICE_ID_PATTERN = /^VLUU-[0-9A-F]{4}$/;
const MAX_SEED_ASSETS = 32;

interface InternalState {
  deviceId: string;
  items: Map<string, MediaItem>;
  order: string[];
  activeId: string | null;
  settings: DeviceSettings;
  revision: number;
}

export interface SimulatorGatewayOptions {
  store?: SimulatorStore;
  seedLoader?: SeedLoader;
  storageBudgetBytes?: number;
  now?: () => number;
  idFactory?: () => string;
  deviceIdFactory?: () => string;
}

function randomHex(length: number): string {
  const bytes = new Uint8Array(Math.ceil(length / 2));
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, length);
}

function defaultMediaId(): string {
  return `m_${Date.now().toString(36)}_${randomHex(8)}`;
}

function defaultDeviceId(): string {
  return `${AP_PREFIX}${randomHex(4).toUpperCase()}`;
}

function storageError(message: string, cause?: unknown): GatewayError {
  return new GatewayError('storage', message, { cause });
}

function cloneSettings(settings: DeviceSettings): DeviceSettings {
  return { ...settings };
}

function toMetadata(item: MediaItem): MediaMetadata {
  const metadata: MediaMetadata = {
    id: item.id,
    name: item.name,
    fileName: item.fileName,
    kind: item.kind,
    mimeType: item.mimeType,
    size: item.size,
    width: item.width,
    height: item.height,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
  if (item.gif) metadata.gif = { ...item.gif };
  return metadata;
}

function toPersisted(state: InternalState): PersistedSimulatorState {
  const items: MediaMetadata[] = [];
  for (const id of state.order) {
    const item = state.items.get(id);
    if (item) items.push(toMetadata(item));
  }
  return {
    schemaVersion: 1,
    deviceId: state.deviceId,
    mediaOrder: [...state.order],
    activeId: state.activeId,
    settings: cloneSettings(state.settings),
    items,
  };
}

function sumSizes(state: InternalState): number {
  let total = 0;
  for (const item of state.items.values()) total += item.size;
  return total;
}

function isGifInfo(value: unknown): value is GifInfo {
  if (!value || typeof value !== 'object') return false;
  const gif = value as Partial<GifInfo>;
  return (
    typeof gif.frameCount === 'number' &&
    Number.isInteger(gif.frameCount) &&
    gif.frameCount >= 1 &&
    typeof gif.durationMs === 'number' &&
    Number.isFinite(gif.durationMs) &&
    gif.durationMs >= 0 &&
    (gif.loopCount === null ||
      (typeof gif.loopCount === 'number' && Number.isInteger(gif.loopCount) && gif.loopCount >= 0))
  );
}

function sanitizeSettings(raw: unknown): DeviceSettings {
  const settings = cloneSettings(DEFAULT_SETTINGS);
  if (!raw || typeof raw !== 'object') return settings;
  const candidate = raw as Partial<Record<keyof DeviceSettings, unknown>>;

  if (
    typeof candidate.brightness === 'number' &&
    Number.isInteger(candidate.brightness) &&
    candidate.brightness >= MIN_BRIGHTNESS &&
    candidate.brightness <= MAX_BRIGHTNESS
  ) {
    settings.brightness = candidate.brightness;
  }
  if (
    typeof candidate.sleepTimeoutSec === 'number' &&
    (SLEEP_VALUES as readonly number[]).includes(candidate.sleepTimeoutSec)
  ) {
    settings.sleepTimeoutSec = candidate.sleepTimeoutSec as DeviceSettings['sleepTimeoutSec'];
  }
  if (typeof candidate.slideshowEnabled === 'boolean') {
    settings.slideshowEnabled = candidate.slideshowEnabled;
  }
  if (
    typeof candidate.slideshowIntervalSec === 'number' &&
    (SLIDESHOW_OPTIONS as readonly number[]).includes(candidate.slideshowIntervalSec)
  ) {
    settings.slideshowIntervalSec =
      candidate.slideshowIntervalSec as DeviceSettings['slideshowIntervalSec'];
  }
  return settings;
}

function sanitizeMetadata(raw: unknown): MediaMetadata | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<Record<keyof MediaMetadata, unknown>>;

  if (typeof value.id !== 'string' || !MEDIA_ID_PATTERN.test(value.id)) return null;
  if (typeof value.name !== 'string') return null;
  if (typeof value.kind !== 'string' || !(MEDIA_KINDS as readonly string[]).includes(value.kind)) {
    return null;
  }
  const kind = value.kind as MediaKind;
  if (typeof value.size !== 'number' || !Number.isFinite(value.size) || value.size <= 0) return null;
  if (
    typeof value.width !== 'number' ||
    typeof value.height !== 'number' ||
    !Number.isInteger(value.width) ||
    !Number.isInteger(value.height) ||
    value.width < 1 ||
    value.height < 1 ||
    value.width > MAX_MEDIA_DIMENSION ||
    value.height > MAX_MEDIA_DIMENSION
  ) {
    return null;
  }

  const metadata: MediaMetadata = {
    id: value.id,
    name: normalizeName(value.name),
    fileName:
      typeof value.fileName === 'string' && value.fileName.length > 0
        ? value.fileName
        : `${value.id}.${EXTENSION_BY_KIND[kind]}`,
    kind,
    mimeType: MIME_BY_KIND[kind],
    size: value.size,
    width: value.width,
    height: value.height,
    createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0,
  };
  if (kind === 'gif' && isGifInfo(value.gif)) {
    metadata.gif = {
      frameCount: value.gif.frameCount,
      durationMs: value.gif.durationMs,
      loopCount: value.gif.loopCount,
    };
  }
  return metadata;
}

function hydratePersisted(
  persisted: PersistedSimulatorState,
  blobs: Map<string, Blob>,
  budgetBytes: number,
  makeDeviceId: () => string,
): { state: InternalState; changed: boolean } {
  let changed = false;

  const metadataById = new Map<string, MediaMetadata>();
  for (const raw of Array.isArray(persisted.items) ? persisted.items : []) {
    const metadata = sanitizeMetadata(raw);
    if (metadata) metadataById.set(metadata.id, metadata);
    else changed = true;
  }

  const items = new Map<string, MediaItem>();
  const order: string[] = [];
  let used = 0;

  const storedOrder = Array.isArray(persisted.mediaOrder) ? persisted.mediaOrder : [];
  for (const id of storedOrder) {
    if (typeof id !== 'string' || items.has(id)) {
      changed = true;
      continue;
    }
    const metadata = metadataById.get(id);
    const blob = blobs.get(id);
    if (!metadata || !(blob instanceof Blob)) {
      changed = true;
      continue;
    }
    if (blob.size !== metadata.size || blob.size <= 0 || blob.size > MAX_FILE_BYTES) {
      changed = true;
      continue;
    }
    if (used + blob.size > budgetBytes) {
      changed = true;
      continue;
    }
    used += blob.size;
    items.set(id, { ...metadata, blob });
    order.push(id);
  }

  if (metadataById.size !== items.size) changed = true;

  const activeId =
    typeof persisted.activeId === 'string' && items.has(persisted.activeId)
      ? persisted.activeId
      : (order[0] ?? null);
  if (activeId !== persisted.activeId) changed = true;

  const settings = sanitizeSettings(persisted.settings);
  // Slideshow needs at least two items; normalise stale persisted state.
  if (order.length < 2 && settings.slideshowEnabled) {
    settings.slideshowEnabled = false;
  }
  if (JSON.stringify(settings) !== JSON.stringify(persisted.settings)) changed = true;

  const deviceId = DEVICE_ID_PATTERN.test(persisted.deviceId)
    ? persisted.deviceId
    : makeDeviceId();
  if (deviceId !== persisted.deviceId) changed = true;

  return {
    state: { deviceId, items, order, activeId, settings, revision: 0 },
    changed,
  };
}

function validateName(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) {
    throw new GatewayError('invalid', 'Name cannot be empty.');
  }
  if (collapsed.length > MAX_NAME_LENGTH) {
    throw new GatewayError('invalid', `Name must be ${MAX_NAME_LENGTH} characters or fewer.`);
  }
  return normalizeName(collapsed);
}

function validateMediaPayload(input: {
  kind: MediaKind;
  width: number;
  height: number;
  blob: Blob;
  gif?: GifInfo;
}): void {
  if (!MEDIA_KINDS.includes(input.kind)) {
    throw new GatewayError('invalid', 'Unsupported media type.');
  }
  if (!(input.blob instanceof Blob)) {
    throw new GatewayError('invalid', 'Media payload is missing.');
  }
  if (input.blob.size <= 0) {
    throw new GatewayError('invalid', 'Media file is empty.');
  }
  if (input.blob.size > MAX_FILE_BYTES) {
    throw new GatewayError('invalid', 'Media file exceeds the per-file size limit.');
  }
  if (
    !Number.isInteger(input.width) ||
    !Number.isInteger(input.height) ||
    input.width < 1 ||
    input.height < 1 ||
    input.width > MAX_MEDIA_DIMENSION ||
    input.height > MAX_MEDIA_DIMENSION
  ) {
    throw new GatewayError('invalid', 'Media dimensions are outside the supported range.');
  }
  if (input.kind === 'gif' && !isGifInfo(input.gif)) {
    throw new GatewayError('invalid', 'GIF metadata is missing or invalid.');
  }
}

function validateSettingsPatch(patch: Partial<DeviceSettings>): Partial<DeviceSettings> {
  if (!patch || typeof patch !== 'object') {
    throw new GatewayError('invalid', 'No settings were provided.');
  }

  const allowedKeys = new Set<keyof DeviceSettings>([
    'brightness',
    'sleepTimeoutSec',
    'slideshowEnabled',
    'slideshowIntervalSec',
  ]);
  const cleaned: Partial<DeviceSettings> = {};

  for (const [rawKey, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (!allowedKeys.has(rawKey as keyof DeviceSettings)) {
      throw new GatewayError('invalid', `Unknown setting: ${rawKey}`);
    }
    const key = rawKey as keyof DeviceSettings;

    if (key === 'brightness') {
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < MIN_BRIGHTNESS ||
        value > MAX_BRIGHTNESS
      ) {
        throw new GatewayError('invalid', `Brightness must be an integer ${MIN_BRIGHTNESS}–${MAX_BRIGHTNESS}.`);
      }
      cleaned.brightness = value;
    } else if (key === 'sleepTimeoutSec') {
      if (typeof value !== 'number' || !(SLEEP_VALUES as readonly number[]).includes(value)) {
        throw new GatewayError('invalid', 'Sleep timeout is not an allowed value.');
      }
      cleaned.sleepTimeoutSec = value as DeviceSettings['sleepTimeoutSec'];
    } else if (key === 'slideshowEnabled') {
      if (typeof value !== 'boolean') {
        throw new GatewayError('invalid', 'Slideshow enabled must be a boolean.');
      }
      cleaned.slideshowEnabled = value;
    } else if (key === 'slideshowIntervalSec') {
      if (typeof value !== 'number' || !(SLIDESHOW_OPTIONS as readonly number[]).includes(value)) {
        throw new GatewayError('invalid', 'Slideshow interval is not an allowed value.');
      }
      cleaned.slideshowIntervalSec = value as DeviceSettings['slideshowIntervalSec'];
    }
  }

  if (Object.keys(cleaned).length === 0) {
    throw new GatewayError('invalid', 'No settings were provided.');
  }
  return cleaned;
}

function buildSnapshot(state: InternalState, budgetBytes: number): StudioSnapshot {
  const media: MediaItem[] = [];
  for (const id of state.order) {
    const item = state.items.get(id);
    if (item) media.push(item);
  }
  const usedBytes = media.reduce((sum, item) => sum + item.size, 0);
  const activeId =
    state.activeId && state.items.has(state.activeId) ? state.activeId : (media[0]?.id ?? null);

  return {
    device: {
      id: state.deviceId,
      ssid: state.deviceId,
      targetAddress: TARGET_AP_ADDRESS,
      firmwareVersion: FIRMWARE_VERSION,
      transport: 'simulator',
      display: { width: DISPLAY_SIZE, height: DISPLAY_SIZE },
      storage: {
        totalBytes: budgetBytes,
        usedBytes,
        maxItems: MAX_MEDIA_ITEMS,
      },
    },
    media,
    activeId,
    settings: cloneSettings(state.settings),
    revision: state.revision,
  };
}

/**
 * Browser-local simulated VLUU device.
 * Persists media blobs + state in IndexedDB (or an injected store), enforces
 * quotas, serialises mutations, and rolls back on persistence failure.
 */
export class SimulatorGateway implements VluuGateway {
  readonly kind = 'simulator' as const;

  private readonly store: SimulatorStore;
  private readonly seedLoader: SeedLoader;
  private readonly budgetBytes: number;
  private readonly now: () => number;
  private readonly idFactory: () => string;
  private readonly deviceIdFactory: () => string;

  private state: InternalState | null = null;
  private initPromise: Promise<StudioSnapshot> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<GatewayListener>();

  constructor(options: SimulatorGatewayOptions = {}) {
    this.store = options.store ?? createDefaultSimulatorStore();
    this.seedLoader = options.seedLoader ?? (() => loadDemoAssets());
    this.budgetBytes = options.storageBudgetBytes ?? SIMULATOR_STORAGE_BYTES;
    this.now = options.now ?? (() => Date.now());
    this.idFactory = options.idFactory ?? defaultMediaId;
    this.deviceIdFactory = options.deviceIdFactory ?? defaultDeviceId;
  }

  init(): Promise<StudioSnapshot> {
    if (this.state) return Promise.resolve(this.buildSnapshot());
    if (!this.initPromise) {
      this.initPromise = this.initialize().catch((error: unknown) => {
        this.initPromise = null;
        throw error;
      });
    }
    return this.initPromise;
  }

  getSnapshot(): StudioSnapshot {
    return this.buildSnapshot();
  }

  subscribe(listener: GatewayListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  addMedia(input: NewMediaInput): Promise<StudioSnapshot> {
    return this.run(async () => {
      const previous = this.requireState();
      validateMediaPayload(input);

      const used = sumSizes(previous);
      if (previous.order.length >= MAX_MEDIA_ITEMS) {
        throw new GatewayError(
          'library_full',
          `The simulator library is limited to ${MAX_MEDIA_ITEMS} items. Delete something first.`,
        );
      }
      if (used + input.blob.size > this.budgetBytes) {
        throw new GatewayError(
          'quota',
          `Not enough simulator storage. ${formatMegabytes(this.budgetBytes - used)} free, this file needs ${formatMegabytes(input.blob.size)}.`,
        );
      }

      const id = this.uniqueMediaId(previous);
      const now = this.now();
      const item: MediaItem = {
        id,
        name: normalizeName(input.name),
        fileName:
          input.fileName.trim().length > 0
            ? input.fileName.trim()
            : `${id}.${EXTENSION_BY_KIND[input.kind]}`,
        kind: input.kind,
        mimeType: MIME_BY_KIND[input.kind],
        size: input.blob.size,
        width: input.width,
        height: input.height,
        createdAt: now,
        updatedAt: now,
        blob: input.blob,
      };
      if (input.gif) item.gif = { ...input.gif };

      try {
        await this.store.putBlob(id, input.blob);
      } catch (cause) {
        throw storageError('Media could not be written to simulator storage.', cause);
      }

      const next: InternalState = {
        ...previous,
        items: new Map(previous.items).set(id, item),
        order: [...previous.order, id],
        activeId: previous.activeId ?? id,
        revision: previous.revision + 1,
      };

      try {
        return await this.commit(next, previous);
      } catch (error) {
        try {
          await this.store.deleteBlob(id);
        } catch {
          // Best-effort cleanup; the state already points at the previous snapshot.
        }
        throw error;
      }
    });
  }

  replaceMedia(id: string, input: ReplaceMediaInput): Promise<StudioSnapshot> {
    return this.run(async () => {
      const previous = this.requireState();
      const old = previous.items.get(id);
      if (!old) throw new GatewayError('not_found', 'That media item no longer exists.');
      validateMediaPayload(input);

      const used = sumSizes(previous);
      const available = this.budgetBytes - (used - old.size);
      if (input.blob.size > available) {
        throw new GatewayError(
          'quota',
          `Not enough simulator storage for the edited copy. ${formatMegabytes(available)} available, copy needs ${formatMegabytes(input.blob.size)}.`,
        );
      }

      try {
        await this.store.putBlob(id, input.blob);
      } catch (cause) {
        throw storageError('The edited copy could not be written to simulator storage.', cause);
      }

      const updated: MediaItem = {
        ...old,
        kind: input.kind,
        mimeType: MIME_BY_KIND[input.kind],
        size: input.blob.size,
        width: input.width,
        height: input.height,
        updatedAt: this.now(),
        blob: input.blob,
      };
      if (input.gif) updated.gif = { ...input.gif };
      else delete updated.gif;

      const next: InternalState = {
        ...previous,
        items: new Map(previous.items).set(id, updated),
        revision: previous.revision + 1,
      };

      try {
        return await this.commit(next, previous);
      } catch (error) {
        try {
          await this.store.putBlob(id, old.blob);
        } catch {
          // Best-effort restore of the previous blob.
        }
        throw error;
      }
    });
  }

  renameMedia(id: string, name: string): Promise<StudioSnapshot> {
    return this.run(async () => {
      const previous = this.requireState();
      const old = previous.items.get(id);
      if (!old) throw new GatewayError('not_found', 'That media item no longer exists.');
      const cleanName = validateName(name);
      if (cleanName === old.name) return this.buildSnapshot();

      const updated: MediaItem = { ...old, name: cleanName, updatedAt: this.now() };
      const next: InternalState = {
        ...previous,
        items: new Map(previous.items).set(id, updated),
        revision: previous.revision + 1,
      };
      return this.commit(next, previous);
    });
  }

  deleteMedia(id: string): Promise<StudioSnapshot> {
    return this.run(async () => {
      const previous = this.requireState();
      const index = previous.order.indexOf(id);
      const old = previous.items.get(id);
      if (index === -1 || !old) {
        throw new GatewayError('not_found', 'That media item no longer exists.');
      }

      const order = previous.order.filter((itemId) => itemId !== id);
      const items = new Map(previous.items);
      items.delete(id);

      let activeId = previous.activeId;
      if (previous.activeId === id) {
        activeId = previous.order[index + 1] ?? previous.order[index - 1] ?? null;
      }
      if (activeId && !items.has(activeId)) activeId = order[0] ?? null;

      const next: InternalState = {
        ...previous,
        items,
        order,
        activeId,
        settings:
          order.length < 2 && previous.settings.slideshowEnabled
            ? { ...previous.settings, slideshowEnabled: false }
            : previous.settings,
        revision: previous.revision + 1,
      };

      const snapshot = await this.commit(next, previous);
      try {
        await this.store.deleteBlob(id);
      } catch {
        // Orphaned blob is harmless and is cleared by Reset simulator.
      }
      return snapshot;
    });
  }

  reorderMedia(orderedIds: string[]): Promise<StudioSnapshot> {
    return this.run(async () => {
      const previous = this.requireState();

      const unique = new Set(orderedIds);
      const isValidPermutation =
        orderedIds.length === previous.order.length &&
        unique.size === previous.order.length &&
        orderedIds.every((id) => previous.items.has(id));

      if (!isValidPermutation) {
        throw new GatewayError('invalid', 'The new order must include every library item exactly once.');
      }
      if (orderedIds.every((id, index) => id === previous.order[index])) {
        return this.buildSnapshot();
      }

      const next: InternalState = {
        ...previous,
        order: [...orderedIds],
        revision: previous.revision + 1,
      };
      return this.commit(next, previous);
    });
  }

  setActiveMedia(id: string | null): Promise<StudioSnapshot> {
    return this.run(async () => {
      const previous = this.requireState();

      if (id === null) {
        if (previous.order.length > 0) {
          throw new GatewayError('invalid', 'The library is not empty; choose an item to show.');
        }
        if (previous.activeId === null) return this.buildSnapshot();
        return this.commit({ ...previous, activeId: null, revision: previous.revision + 1 }, previous);
      }

      if (!previous.items.has(id)) {
        throw new GatewayError('not_found', 'That media item no longer exists.');
      }
      if (previous.activeId === id) return this.buildSnapshot();

      const next: InternalState = {
        ...previous,
        activeId: id,
        revision: previous.revision + 1,
      };
      return this.commit(next, previous);
    });
  }

  updateSettings(patch: Partial<DeviceSettings>): Promise<StudioSnapshot> {
    return this.run(async () => {
      const previous = this.requireState();
      const cleaned = validateSettingsPatch(patch);
      if (cleaned.slideshowEnabled === true && previous.order.length < 2) {
        throw new GatewayError(
          'invalid',
          'Add at least two media items before enabling the slideshow.',
        );
      }
      const settings: DeviceSettings = { ...previous.settings, ...cleaned };

      const unchanged = (Object.keys(cleaned) as (keyof DeviceSettings)[]).every(
        (key) => previous.settings[key] === settings[key],
      );
      if (unchanged) return this.buildSnapshot();

      const next: InternalState = {
        ...previous,
        settings,
        revision: previous.revision + 1,
      };
      return this.commit(next, previous);
    });
  }

  reset(): Promise<StudioSnapshot> {
    return this.enqueue(async () => {
      try {
        await this.store.clear();
      } catch (cause) {
        throw storageError('Simulator storage could not be cleared.', cause);
      }

      const previous = this.state;
      const state: InternalState = {
        deviceId: previous?.deviceId ?? this.deviceIdFactory(),
        items: new Map(),
        order: [],
        activeId: null,
        settings: cloneSettings(DEFAULT_SETTINGS),
        revision: (previous?.revision ?? 0) + 1,
      };

      await this.seedIntoState(state);

      try {
        await this.store.saveState(toPersisted(state));
      } catch (cause) {
        throw storageError('Simulator data could not be saved after reset.', cause);
      }

      this.state = state;
      this.emit();
      return this.buildSnapshot();
    });
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async initialize(): Promise<StudioSnapshot> {
    let persisted: PersistedSimulatorState | null;
    try {
      persisted = await this.store.loadState();
    } catch (cause) {
      throw storageError(
        'Simulator storage could not be opened. Your browser may be blocking IndexedDB.',
        cause,
      );
    }

    if (persisted && persisted.schemaVersion === 1) {
      let blobs: Map<string, Blob>;
      try {
        blobs = await this.store.getBlobs();
      } catch (cause) {
        throw storageError('Saved simulator media could not be read.', cause);
      }

      const { state, changed } = hydratePersisted(
        persisted,
        blobs,
        this.budgetBytes,
        this.deviceIdFactory,
      );
      this.state = state;

      if (changed) {
        try {
          await this.store.saveState(toPersisted(state));
        } catch (cause) {
          throw storageError('Reconciled simulator data could not be saved.', cause);
        }
      }
      return this.buildSnapshot();
    }

    // First launch, or an unsupported persisted schema: start fresh and seed.
    const state: InternalState = {
      deviceId: this.deviceIdFactory(),
      items: new Map(),
      order: [],
      activeId: null,
      settings: cloneSettings(DEFAULT_SETTINGS),
      revision: 0,
    };

    try {
      await this.store.clear();
    } catch (cause) {
      throw storageError('Simulator storage could not be prepared.', cause);
    }

    await this.seedIntoState(state);

    try {
      await this.store.saveState(toPersisted(state));
    } catch (cause) {
      throw storageError('Simulator data could not be saved.', cause);
    }

    this.state = state;
    return this.buildSnapshot();
  }

  private async seedIntoState(state: InternalState): Promise<void> {
    let assets: SeedAsset[];
    try {
      assets = await this.seedLoader();
    } catch {
      assets = [];
    }

    const now = this.now();
    let used = sumSizes(state);

    for (let index = 0; index < assets.length && index < MAX_SEED_ASSETS; index += 1) {
      const asset = assets[index];
      if (!asset) continue;
      if (state.order.length >= MAX_MEDIA_ITEMS) break;
      if (!(asset.blob instanceof Blob)) continue;

      const size = asset.blob.size;
      if (size <= 0 || size > MAX_FILE_BYTES || used + size > this.budgetBytes) continue;
      if (!MEDIA_KINDS.includes(asset.kind)) continue;
      if (asset.kind === 'gif' && !isGifInfo(asset.gif)) continue;

      const baseId = MEDIA_ID_PATTERN.test(asset.id)
        ? asset.id
        : `demo-${String(index + 1).padStart(2, '0')}`;
      let id = baseId;
      let suffix = 2;
      while (state.items.has(id)) {
        id = `${baseId.slice(0, 34)}-${suffix}`;
        suffix += 1;
      }

      try {
        await this.store.putBlob(id, asset.blob);
      } catch (cause) {
        throw storageError('Demo media could not be saved to simulator storage.', cause);
      }

      const createdAt = now - index * 3_600_000;
      const item: MediaItem = {
        id,
        name: normalizeName(asset.name),
        fileName: asset.fileName,
        kind: asset.kind,
        mimeType: MIME_BY_KIND[asset.kind],
        size,
        width: asset.width,
        height: asset.height,
        createdAt,
        updatedAt: createdAt,
        blob: asset.blob,
      };
      if (asset.kind === 'gif' && asset.gif) item.gif = { ...asset.gif };

      state.items.set(id, item);
      state.order.push(id);
      used += size;
    }

    state.activeId = state.order[0] ?? null;
  }

  private async ready(): Promise<void> {
    if (!this.state) await this.init();
  }

  private requireState(): InternalState {
    if (!this.state) {
      throw new GatewayError('unavailable', 'The simulator is not ready yet.');
    }
    return this.state;
  }

  private buildSnapshot(): StudioSnapshot {
    return buildSnapshot(this.requireState(), this.budgetBytes);
  }

  private emit(): void {
    if (!this.state) return;
    const snapshot = buildSnapshot(this.state, this.budgetBytes);
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // A misbehaving subscriber must not break the gateway queue.
      }
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Ensure initialised, then serialise a mutation through the queue. */
  private async run<T>(task: () => Promise<T>): Promise<T> {
    await this.ready();
    return this.enqueue(task);
  }

  /**
   * Optimistically publish `next`, persist it, and roll back to `previous`
   * (re-emitting) if persistence fails.
   */
  private async commit(next: InternalState, previous: InternalState): Promise<StudioSnapshot> {
    this.state = next;
    this.emit();
    try {
      await this.store.saveState(toPersisted(next));
    } catch (cause) {
      this.state = previous;
      this.emit();
      throw storageError(
        'Simulator data could not be saved. Browser storage may be full or unavailable.',
        cause,
      );
    }
    return this.buildSnapshot();
  }

  private uniqueMediaId(state: InternalState): string {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const candidate = this.idFactory();
      if (MEDIA_ID_PATTERN.test(candidate) && !state.items.has(candidate)) return candidate;
    }
    return defaultMediaId();
  }
}
