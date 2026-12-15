import type { MediaWorkerRequest, MediaWorkerResponse } from './media.worker';
import {
  MediaEngineCancelledError,
  MediaEngineError,
  type EngineProgress,
  type MediaEngineFailure,
  type MediaJob,
  type MediaOptimizeResult,
} from './types';

export interface RunMediaJobOptions {
  onProgress?: (progress: EngineProgress) => void;
  signal?: AbortSignal;
}

interface PendingEntry {
  resolve: (result: MediaOptimizeResult) => void;
  reject: (error: unknown) => void;
  onProgress?: (progress: EngineProgress) => void;
  cleanup?: () => void;
}

let worker: Worker | null = null;
let sequence = 0;
const pending = new Map<number, PendingEntry>();

function failAllPending(error: unknown): void {
  const entries = [...pending.values()];
  pending.clear();
  for (const entry of entries) {
    entry.cleanup?.();
    entry.reject(error);
  }
}

function terminateWorker(): void {
  if (worker) {
    worker.terminate();
    worker = null;
  }
}

function ensureWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (worker) return worker;
  try {
    const created = new Worker(new URL('./media.worker.ts', import.meta.url), {
      type: 'module',
      name: 'vluu-media',
    });
    created.onmessage = (event: MessageEvent<MediaWorkerResponse>) => {
      const message = event.data;
      const entry = pending.get(message.id);
      if (!entry) return;
      if (message.type === 'progress') {
        entry.onProgress?.(message.progress);
        return;
      }
      pending.delete(message.id);
      entry.cleanup?.();
      if (message.type === 'result') {
        entry.resolve(message.result);
      } else if (message.error.code === 'cancelled') {
        entry.reject(new MediaEngineCancelledError(message.error.message));
      } else {
        entry.reject(
          new MediaEngineError(message.error.code as MediaEngineFailure['code'], message.error.message),
        );
      }
    };
    created.onerror = (event) => {
      terminateWorker();
      failAllPending(
        new MediaEngineError(
          'internal',
          event.message || 'The media processing worker stopped unexpectedly.',
        ),
      );
    };
    worker = created;
    return worker;
  } catch {
    worker = null;
    return null;
  }
}

/** Cancel the active job: the worker is terminated and a fresh one starts on the next job. */
export function cancelMediaJobs(): void {
  const hadWork = pending.size > 0;
  terminateWorker();
  failAllPending(new MediaEngineCancelledError());
  if (!hadWork) return;
}

/**
 * Run a photo or GIF optimisation job. Heavy work happens in a dedicated Web
 * Worker (lazy-loaded on first use); if workers are unavailable the same pure
 * engine runs on the main thread instead.
 *
 * `job.bytes` is transferred to the worker and detached from the caller.
 */
export async function runMediaJob(
  job: MediaJob,
  options: RunMediaJobOptions = {},
): Promise<MediaOptimizeResult> {
  if (options.signal?.aborted) throw new MediaEngineCancelledError();

  const activeWorker = ensureWorker();
  if (!activeWorker) {
    const { optimizeMedia } = await import('./engine');
    return optimizeMedia(job, {
      onProgress: options.onProgress,
      isCancelled: () => Boolean(options.signal?.aborted),
    });
  }

  const id = (sequence += 1);
  return new Promise<MediaOptimizeResult>((resolve, reject) => {
    const signal = options.signal;
    const onAbort = () => {
      terminateWorker();
      failAllPending(new MediaEngineCancelledError());
    };
    const entry: PendingEntry = {
      resolve,
      reject,
      onProgress: options.onProgress,
      cleanup: () => signal?.removeEventListener('abort', onAbort),
    };
    pending.set(id, entry);
    signal?.addEventListener('abort', onAbort, { once: true });

    const request: MediaWorkerRequest = { id, job };
    try {
      activeWorker.postMessage(request, [job.bytes]);
    } catch (error) {
      pending.delete(id);
      entry.cleanup?.();
      reject(
        new MediaEngineError(
          'internal',
          error instanceof Error ? error.message : 'Could not start media processing.',
        ),
      );
    }
  });
}
