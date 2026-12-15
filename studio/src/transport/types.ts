import type {
  ConnectionStatus,
  DeviceHealth,
  DeviceSettings,
  NewMediaInput,
  PlaybackAction,
  ReplaceMediaInput,
  StudioSnapshot,
} from '../domain/types';

export type GatewayKind = 'simulator' | 'device';

export type GatewayErrorCode =
  | 'invalid'
  | 'forbidden'
  | 'not_found'
  | 'quota'
  | 'library_full'
  | 'storage'
  | 'unavailable'
  | 'unsupported'
  | 'busy'
  | 'protocol';

export class GatewayError extends Error {
  readonly code: GatewayErrorCode;

  constructor(code: GatewayErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'GatewayError';
    this.code = code;
  }
}

export function isGatewayError(error: unknown): error is GatewayError {
  return error instanceof GatewayError;
}

/** User-facing error text with a safe fallback. */
export function errorMessage(error: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === 'string' && error.trim().length > 0) return error;
  return fallback;
}

export type GatewayListener = (snapshot: StudioSnapshot) => void;

/**
 * The single surface the Studio UI uses to read and mutate the device.
 * Implementations: SimulatorGateway (M1, active) and HttpGateway (M3, not bound).
 */
export interface VluuGateway {
  readonly kind: GatewayKind;

  /** Idempotent bootstrap. Subsequent calls return the current snapshot. */
  init(): Promise<StudioSnapshot>;
  getSnapshot(): StudioSnapshot;
  subscribe(listener: GatewayListener): () => void;

  addMedia(input: NewMediaInput): Promise<StudioSnapshot>;
  replaceMedia(id: string, input: ReplaceMediaInput): Promise<StudioSnapshot>;
  renameMedia(id: string, name: string): Promise<StudioSnapshot>;
  deleteMedia(id: string): Promise<StudioSnapshot>;
  reorderMedia(orderedIds: string[]): Promise<StudioSnapshot>;
  setActiveMedia(id: string | null): Promise<StudioSnapshot>;
  updateSettings(patch: Partial<DeviceSettings>): Promise<StudioSnapshot>;

  /** Simulator-only maintenance operation; device transport reports `unsupported`. */
  reset(): Promise<StudioSnapshot>;

  /** Optional real-device health probe. */
  checkHealth?(): Promise<DeviceHealth>;

  /** Optional real-device connection status. */
  getConnectionStatus?(): ConnectionStatus;

  /** Optional real-device playback command (play/pause/next/prev/wake/sleep). */
  controlPlayback?(action: PlaybackAction): Promise<StudioSnapshot>;

  /** Optional real-device factory reset requiring explicit confirmation token. */
  factoryReset?(confirmationToken: string): Promise<StudioSnapshot>;
}
