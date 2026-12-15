import { SimulatorGateway } from './simulator/simulatorGateway';
import type { VluuGateway } from './types';

export type { VluuGateway, GatewayKind, GatewayErrorCode, GatewayListener } from './types';
export { GatewayError, errorMessage, isGatewayError } from './types';
export { SimulatorGateway } from './simulator/simulatorGateway';
export { HttpGateway } from './http/httpGateway';

/**
 * Active transport for M1: the browser-local simulator, always.
 * Real-device selection is intentionally not wired until M3.
 */
export function createGateway(): VluuGateway {
  return new SimulatorGateway();
}
