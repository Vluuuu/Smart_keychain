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
  };
}

export interface StudioSnapshot {
  device: DeviceInfo;
  /** Always in explicit playback order. */
  media: MediaItem[];
  activeId: string | null;
  settings: DeviceSettings;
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
}

export interface ReplaceMediaInput {
  kind: MediaKind;
  mimeType: MediaMimeType;
  width: number;
  height: number;
  blob: Blob;
  gif?: GifInfo;
}
