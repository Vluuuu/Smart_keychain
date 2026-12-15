export type MediaKind = 'jpeg' | 'png' | 'gif';
export type MediaMimeType = 'image/jpeg' | 'image/png' | 'image/gif';

export type RouteName = 'overview' | 'library' | 'editor' | 'settings';

export type SleepTimeoutSec = 0 | 15 | 30 | 60 | 300;
export type SlideshowIntervalSec = 3 | 5 | 10 | 30;

/** Structural GIF metadata parsed from the file itself. */
export interface GifInfo {
  frameCount: number;
  /** Sum of Graphic Control Extension frame delays in milliseconds. */
  durationMs: number;
  /** Raw NETSCAPE/ANIMEXTS loop value: 0 = infinite, null = no loop extension. */
  loopCount: number | null;
}

export interface MediaMetadata {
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

export interface MediaItem extends MediaMetadata {
  blob: Blob;
}

export interface DeviceSettings {
  /** Simulated screen brightness, integer 20–100. */
  brightness: number;
  /** 0 means never sleep. */
  sleepTimeoutSec: SleepTimeoutSec;
  slideshowEnabled: boolean;
  slideshowIntervalSec: SlideshowIntervalSec;
}

export interface DeviceCapabilities {
  gpioMapVerified: boolean;
  backlightPwmVerified: boolean;
  batteryMonitorVerified: boolean;
  chargerVerified: boolean;
  psramAvailable: boolean;
  psramBytes: number;
  flashBytes: number;
  displayInitialized: boolean;
  storageMounted: boolean;
  wifiOnDemand: boolean;
  factoryResetSupported: boolean;
}

export interface DevicePlaybackState {
  asleep: boolean;
  paused: boolean;
  slideshowActive: boolean;
  currentGifFrame: number;
  currentGifLoop: number;
  gifFinished: boolean;
}

export interface DeviceHealth {
  ok: boolean;
  uptimeMs: number;
  wifiActive?: boolean;
  storageMounted?: boolean;
}

export type PlaybackAction =
  | 'play'
  | 'pause'
  | 'toggle_pause'
  | 'next'
  | 'prev'
  | 'wake'
  | 'sleep';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error';

export interface DeviceInfo {
  id: string;
  ssid: string;
  targetAddress: string;
  firmwareVersion: string;
  transport: 'simulator' | 'device';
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

export interface StudioSnapshot {
  device: DeviceInfo;
  /** Always in explicit playback order. */
  media: MediaItem[];
  activeId: string | null;
  settings: DeviceSettings;
  /** Optional real-device playback telemetry (not simulated). */
  playback?: DevicePlaybackState;
  /** Monotonic in-memory revision; not persisted. */
  revision: number;
}

export interface PersistedSimulatorState {
  schemaVersion: 1;
  deviceId: string;
  mediaOrder: string[];
  activeId: string | null;
  settings: DeviceSettings;
  items: MediaMetadata[];
}

export interface NewMediaInput {
  name: string;
  fileName: string;
  kind: MediaKind;
  mimeType: MediaMimeType;
  width: number;
  height: number;
  blob: Blob;
  gif?: GifInfo;
  onProgress?: (loaded: number, total: number) => void;
}

export interface ReplaceMediaInput {
  kind: MediaKind;
  mimeType: MediaMimeType;
  width: number;
  height: number;
  blob: Blob;
  gif?: GifInfo;
  onProgress?: (loaded: number, total: number) => void;
}
