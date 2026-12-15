import { optimizeMedia } from './engine';
import {
  MediaEngineCancelledError,
  MediaEngineError,
  type EngineProgress,
  type MediaJob,
  type MediaOptimizeResult,
} from './types';

export interface MediaWorkerRequest {
  id: number;
  job: MediaJob;
}

export type MediaWorkerResponse =
  | { id: number; type: 'progress'; progress: EngineProgress }
  | { id: number; type: 'result'; result: MediaOptimizeResult }
  | { id: number; type: 'error'; error: { code: string; message: string } };

interface WorkerScope {
  postMessage(message: MediaWorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<MediaWorkerRequest>) => void) | null;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event: MessageEvent<MediaWorkerRequest>) => {
  const { id, job } = event.data;
  void (async () => {
    try {
      const result = await optimizeMedia(job, {
        onProgress: (progress) => scope.postMessage({ id, type: 'progress', progress }),
      });
      // Make sure the output bytes own a full, transferable ArrayBuffer.
      const bytes =
        result.bytes.byteOffset === 0 &&
        result.bytes.byteLength === result.bytes.buffer.byteLength
          ? result.bytes
          : result.bytes.slice();
      result.bytes = bytes;
      scope.postMessage({ id, type: 'result', result }, [bytes.buffer as ArrayBuffer]);
    } catch (error) {
      let payload: { code: string; message: string };
      if (error instanceof MediaEngineError) {
        payload = { code: error.code, message: error.message };
      } else if (error instanceof MediaEngineCancelledError) {
        payload = { code: 'cancelled', message: error.message };
      } else {
        payload = {
          code: 'internal',
          message: error instanceof Error ? error.message : 'Media processing failed unexpectedly.',
        };
      }
      scope.postMessage({ id, type: 'error', error: payload });
    }
  })();
};
