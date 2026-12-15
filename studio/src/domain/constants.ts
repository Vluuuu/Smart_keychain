import type {
  DeviceSettings,
  MediaKind,
  MediaMimeType,
  SleepTimeoutSec,
  SlideshowIntervalSec,
} from './types';

/** Target display size in pixels — fixed product requirement. */
export const DISPLAY_SIZE = 240;

/** Device output limits (provisional simulator policy; reconcile with firmware in M3). */
export const MAX_FILE_BYTES = 512 * 1024;
export const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
export const MAX_MEDIA_ITEMS = 24;
export const MAX_NAME_LENGTH = 40;
export const MAX_MEDIA_DIMENSION = 4096;

/** Source upload limits — separate from the device output profile. */
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
export const MAX_SOURCE_DIMENSION = 4096;

/** Resource guardrails for browser-side decoding. */
export const MAX_GIF_FRAMES = 1200;
/** Bounded decoded-memory budget: two source-size compositing buffers plus output frames. */
export const MAX_DECODED_MEMORY_BYTES = 320 * 1024 * 1024;
/** Bytes per transformed 240 × 240 RGBA frame. */
export const OUTPUT_FRAME_BYTES = DISPLAY_SIZE * DISPLAY_SIZE * 4;

export const MIN_BRIGHTNESS = 20;
export const MAX_BRIGHTNESS = 100;

export const TARGET_AP_ADDRESS = '192.168.4.1';
export const AP_PREFIX = 'VLUU-';
export const FACTORY_RESET_TOKEN = 'RESET-VLUU';
export const FIRMWARE_VERSION = '0.1.0-sim';
export const STUDIO_VERSION = '0.3.0';

export const MEDIA_KINDS: readonly MediaKind[] = ['jpeg', 'png', 'gif'];

export const MIME_BY_KIND: Record<MediaKind, MediaMimeType> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
};

export const KIND_LABEL: Record<MediaKind, string> = {
  jpeg: 'JPG',
  png: 'PNG',
  gif: 'GIF',
};

export const EXTENSION_BY_KIND: Record<MediaKind, string> = {
  jpeg: 'jpg',
  png: 'png',
  gif: 'gif',
};

export const ACCEPTED_FILE_ATTRIBUTE = '.jpg,.jpeg,.png,.gif,image/jpeg,image/png,image/gif';

export const SLEEP_OPTIONS: readonly { value: SleepTimeoutSec; label: string }[] = [
  { value: 15, label: '15s' },
  { value: 30, label: '30s' },
  { value: 60, label: '1m' },
  { value: 300, label: '5m' },
  { value: 0, label: 'Never' },
];

export const SLEEP_VALUES: readonly SleepTimeoutSec[] = SLEEP_OPTIONS.map((option) => option.value);

export const SLIDESHOW_OPTIONS: readonly SlideshowIntervalSec[] = [3, 5, 10, 30];

export const DEFAULT_SETTINGS: DeviceSettings = {
  brightness: 85,
  sleepTimeoutSec: 60,
  slideshowEnabled: false,
  slideshowIntervalSec: 5,
};

/** Placeholder demo budget for a 4 MB flash part; not a hardware measurement. */
export const SIMULATOR_STORAGE_BYTES = MAX_TOTAL_BYTES;
