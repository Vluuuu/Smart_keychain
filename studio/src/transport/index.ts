import { TARGET_AP_ADDRESS } from '../domain/constants';
import { HttpGateway } from './http/httpGateway';
import { SimulatorGateway } from './simulator/simulatorGateway';
import type { GatewayKind, VluuGateway } from './types';

export type { VluuGateway, GatewayKind, GatewayErrorCode, GatewayListener } from './types';
export { GatewayError, errorMessage, isGatewayError } from './types';
export { SimulatorGateway } from './simulator/simulatorGateway';
export { HttpGateway } from './http/httpGateway';

export interface TransportSelection {
  kind: GatewayKind;
  deviceUrl?: string;
}

export interface TransportEnvInput {
  buildTransport?: string;
  hostname?: string;
  origin?: string;
  search?: string;
}

function sanitizeHttpUrl(raw: string | null): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

/**
 * Resolves whether Studio runs in browser-local simulator mode or against a
 * real ESP32-S3 device AP (or host-side HTTP mock).
 *
 * Precedence:
 * 1. Explicit URL query `?transport=simulator` or `?transport=device[&deviceUrl=...]`.
 * 2. Embedded device build (`VITE_VLUU_TRANSPORT=device`).
 * 3. Page served directly from the ESP32 AP (`192.168.4.1`).
 * 4. Default: `simulator` (preserves offline browser Studio without hardware).
 */
export function resolveTransportSelection(input?: TransportEnvInput): TransportSelection {
  const buildTransport =
    input?.buildTransport ?? (import.meta.env.VITE_VLUU_TRANSPORT as string | undefined);
  const loc = typeof window !== 'undefined' ? window.location : undefined;
  const hostname = input?.hostname ?? loc?.hostname ?? '';
  const origin = input?.origin ?? loc?.origin ?? '';
  const search = input?.search ?? loc?.search ?? '';

  const params = new URLSearchParams(search);
  const queryTransport = params.get('transport');
  const queryDeviceUrl = sanitizeHttpUrl(params.get('deviceUrl'));

  if (queryTransport === 'simulator') {
    return { kind: 'simulator' };
  }

  const sameOriginUrl =
    origin && (origin.startsWith('http://') || origin.startsWith('https://'))
      ? origin
      : `http://${TARGET_AP_ADDRESS}`;

  if (queryTransport === 'device') {
    return { kind: 'device', deviceUrl: queryDeviceUrl ?? sameOriginUrl };
  }

  if (buildTransport === 'device' || hostname === TARGET_AP_ADDRESS) {
    return { kind: 'device', deviceUrl: queryDeviceUrl ?? sameOriginUrl };
  }

  return { kind: 'simulator' };
}

export function createGateway(input?: TransportEnvInput): VluuGateway {
  const selection = resolveTransportSelection(input);
  if (selection.kind === 'device') {
    return new HttpGateway(selection.deviceUrl ?? `http://${TARGET_AP_ADDRESS}`);
  }
  return new SimulatorGateway();
}
