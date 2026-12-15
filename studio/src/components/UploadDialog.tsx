import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useStudio } from '../app/StudioContext';
import {
  allocateUploads,
  createUploadJob,
  outputFileName,
  revokeStagedPreviews,
  stageFiles,
  uploadOutputBlob,
  uploadOutputInfo,
  type StagedUpload,
} from '../app/uploadQueue';
import { KIND_LABEL, MAX_NAME_LENGTH } from '../domain/constants';
import {
  formatBytes,
  formatDuration,
  formatGifLoop,
  pluralize,
} from '../domain/format';
import type { ProbedMedia } from '../domain/validation';
import { cancelMediaJobs, runMediaJob } from '../media/client';
import { MediaEngineCancelledError, MediaEngineError } from '../media/types';
import { Icon } from './Icon';
import { Modal } from './Modal';

interface UploadDialogProps {
  open: boolean;
  files: readonly File[];
  onClose: () => void;
}

interface Progress {
  done: number;
  total: number;
  transferPct?: number;
}

function describeProbe(metadata: ProbedMedia): string {
  const parts: string[] = [
    KIND_LABEL[metadata.kind],
    `${metadata.width} × ${metadata.height}`,
  ];
  if (metadata.gif) {
    parts.push(pluralize(metadata.gif.frameCount, 'frame'));
    if (metadata.gif.durationMs > 0) parts.push(formatDuration(metadata.gif.durationMs));
    parts.push(formatGifLoop(metadata.gif.loopCount));
  }
  parts.push(formatBytes(metadata.size));
  return parts.join(' · ');
}

function isCancellation(error: unknown): boolean {
  return (
    error instanceof MediaEngineCancelledError ||
    (error instanceof MediaEngineError && error.code === 'cancelled')
  );
}

export function UploadDialog({ open, files, onClose }: UploadDialogProps) {
  const { snapshot, actions } = useStudio();
  const isDevice = snapshot.device.transport === 'device';
  const { notify } = actions;
  const titleId = useId();
  const [entries, setEntries] = useState<StagedUpload[]>([]);
  const entriesRef = useRef<StagedUpload[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);
  const [probing, setProbing] = useState(true);
  const [running, setRunning] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [progress, setProgress] = useState<Progress>({ done: 0, total: 0 });
  const [submitError, setSubmitError] = useState<string | null>(null);

  const updateEntries = useCallback((next: StagedUpload[]) => {
    entriesRef.current = next;
    setEntries(next);
  }, []);

  const updateEntry = useCallback(
    (id: string, patch: Partial<StagedUpload>) => {
      updateEntries(
        entriesRef.current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
      );
    },
    [updateEntries],
  );

  /**
   * Optimise staged entries one at a time in the media worker. Each source is
   * processed to the 240 × 240 / 512 KB device profile before it can be added;
   * compliant sources pass through with their original bytes.
   */
  const runOptimization = useCallback(
    async (targets: readonly StagedUpload[]) => {
      if (runningRef.current) return;
      const queue = targets.filter((entry) => entry.stage === 'valid' && entry.metadata);
      if (queue.length === 0) return;

      const controller = new AbortController();
      abortRef.current = controller;
      runningRef.current = true;
      setRunning(true);

      try {
        for (const entry of queue) {
          if (controller.signal.aborted) {
            updateEntry(entry.id, {
              process: { state: 'cancelled', progress: 0, message: 'Processing cancelled.' },
            });
            continue;
          }

          updateEntry(entry.id, {
            result: undefined,
            process: { state: 'processing', progress: 0, message: 'Preparing source…' },
          });

          try {
            const bytes = new Uint8Array(await entry.file.arrayBuffer());
            const job = createUploadJob(entry, bytes);
            if (!job) throw new MediaEngineError('invalid', 'This file is not ready to optimise.');

            const result = await runMediaJob(job, {
              signal: controller.signal,
              onProgress: (update) => {
                if (controller.signal.aborted) return;
                updateEntry(entry.id, {
                  process: {
                    state: 'processing',
                    progress: Math.max(0, Math.min(1, update.progress)),
                    message: update.message,
                  },
                });
              },
            });

            if (controller.signal.aborted) {
              updateEntry(entry.id, {
                process: { state: 'cancelled', progress: 0, message: 'Processing cancelled.' },
              });
              continue;
            }

            updateEntry(entry.id, {
              result,
              process: {
                state: 'done',
                progress: 1,
                message: result.targetMet
                  ? 'Optimised for the 240 × 240 display.'
                  : `Optimised, but still above the ${formatBytes(result.targetBytes)} target.`,
              },
            });
          } catch (error) {
            const cancelled = controller.signal.aborted || isCancellation(error);
            updateEntry(entry.id, {
              process: cancelled
                ? { state: 'cancelled', progress: 0, message: 'Processing cancelled.' }
                : {
                    state: 'error',
                    progress: 0,
                    message: 'Optimisation failed.',
                    error:
                      error instanceof Error
                        ? error.message
                        : 'This file could not be optimised. Try again.',
                  },
            });
          }
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        runningRef.current = false;
        setRunning(false);
      }
    },
    [updateEntry],
  );

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    setProbing(true);
    setCommitting(false);
    setRunning(false);
    setSubmitError(null);
    setProgress({ done: 0, total: 0 });
    updateEntries([]);

    void stageFiles(files).then((staged) => {
      if (cancelled) {
        revokeStagedPreviews(staged);
        return;
      }
      updateEntries(staged);
      setProbing(false);
      void runOptimization(staged);
    });

    return () => {
      cancelled = true;
      const controller = abortRef.current;
      abortRef.current = null;
      runningRef.current = false;
      if (controller) {
        controller.abort();
        cancelMediaJobs();
      }
      const current = entriesRef.current;
      entriesRef.current = [];
      revokeStagedPreviews(current);
    };
  }, [open, files, updateEntries, runOptimization]);

  const allocation = useMemo(
    () =>
      allocateUploads(
        entries,
        snapshot.device.storage.usedBytes,
        snapshot.media.length,
        snapshot.device.storage.totalBytes,
        snapshot.device.storage.maxItems,
      ),
    [entries, snapshot.device.storage, snapshot.media.length],
  );

  const validCount = entries.filter((entry) => entry.stage === 'valid').length;
  const invalidCount = entries.filter((entry) => entry.stage === 'invalid').length;
  const processingCount = entries.filter(
    (entry) => entry.stage === 'valid' && entry.process.state === 'processing',
  ).length;
  const failedCount = entries.filter(
    (entry) =>
      entry.stage === 'valid' &&
      (entry.process.state === 'error' || entry.process.state === 'cancelled'),
  ).length;
  const quotaBlocked = entries.filter(
    (entry) =>
      entry.stage === 'valid' &&
      entry.include &&
      entry.result &&
      allocation.issues.has(entry.id),
  ).length;
  const remainingBytes = Math.max(
    0,
    snapshot.device.storage.totalBytes - snapshot.device.storage.usedBytes - allocation.totalBytes,
  );
  const remainingSlots = Math.max(0, snapshot.device.storage.maxItems - snapshot.media.length - allocation.count);

  const toggleInclude = (id: string) => {
    if (committing) return;
    updateEntries(
      entries.map((entry) => (entry.id === id ? { ...entry, include: !entry.include } : entry)),
    );
  };

  const renameEntry = (id: string, name: string) => {
    updateEntries(entries.map((entry) => (entry.id === id ? { ...entry, name } : entry)));
  };

  const removeEntry = (id: string) => {
    if (committing) return;
    const target = entries.find((entry) => entry.id === id);
    if (target?.previewUrl) {
      try {
        URL.revokeObjectURL(target.previewUrl);
      } catch {
        // Ignore already-revoked URLs.
      }
    }
    updateEntries(entries.filter((entry) => entry.id !== id));
  };

  const handleRetry = (id: string) => {
    if (committing || runningRef.current) return;
    const target = entriesRef.current.find((entry) => entry.id === id);
    if (!target || target.stage !== 'valid') return;
    void runOptimization([target]);
  };

  const handleStop = () => {
    const controller = abortRef.current;
    if (!controller) return;
    controller.abort();
    cancelMediaJobs();
  };

  const handleCommit = async () => {
    if (committing || probing || runningRef.current) return;

    const selected = entries.filter(
      (entry) => entry.stage === 'valid' && entry.result && allocation.allowed.has(entry.id),
    );
    if (selected.length === 0) return;

    setCommitting(true);
    setSubmitError(null);
    setProgress({ done: 0, total: selected.length });

    const addedIds = new Set<string>();
    let failed = 0;

    for (let index = 0; index < selected.length; index += 1) {
      const entry = selected[index];
      const result = entry?.result;
      if (!entry || !result) continue;
      setProgress({ done: index, total: selected.length });

      const fallbackName = entry.file.name.replace(/\.[^.]+$/, '') || 'Untitled';
      const cleanName = entry.name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH) || fallbackName;
      const info = uploadOutputInfo(result);

      const ok = await actions.addMedia({
        name: cleanName,
        fileName: outputFileName(entry.file.name, info.kind),
        kind: info.kind,
        mimeType: info.mimeType,
        width: info.width,
        height: info.height,
        blob: uploadOutputBlob(result),
        ...(info.gif ? { gif: info.gif } : {}),
        ...(isDevice
          ? {
              onProgress: (loaded, total) => {
                const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
                setProgress({ done: index, total: selected.length, transferPct: pct });
              },
            }
          : {}),
      });
      if (ok) addedIds.add(entry.id);
      else failed += 1;
    }

    setCommitting(false);

    if (failed === 0) {
      notify(
        `${pluralize(addedIds.size, 'item')} added to the ${isDevice ? 'device' : 'simulator'} library.`,
        'success',
      );
      onClose();
      return;
    }

    const remaining = entries.filter((entry) => !addedIds.has(entry.id));
    for (const entry of entries) {
      if (addedIds.has(entry.id) && entry.previewUrl) {
        try {
          URL.revokeObjectURL(entry.previewUrl);
        } catch {
          // Ignore already-revoked URLs.
        }
      }
    }
    updateEntries(remaining);
    setSubmitError(
      addedIds.size > 0
        ? `${pluralize(addedIds.size, 'item')} added, ${failed} failed. Review the remaining items and try again.`
        : 'No items were added. Check the error message and try again.',
    );
  };

  const processedCount = entries.filter(
    (entry) => entry.stage === 'valid' && entry.process.state === 'done',
  ).length;
  const buttonLabel = committing
    ? isDevice && progress.transferPct !== undefined
      ? `Uploading ${Math.min(progress.done + 1, progress.total)}/${progress.total} (${progress.transferPct}%)…`
      : `Adding ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`
    : running
      ? `Optimising ${processedCount}/${validCount}…`
      : allocation.count > 0
        ? `Add ${pluralize(allocation.count, 'item')} · ${formatBytes(allocation.totalBytes)}`
        : 'Nothing to add';

  const summaryLead =
    allocation.count > 0
      ? `${allocation.count} of ${pluralize(validCount, 'valid file')} ready to add`
      : running || processingCount > 0
        ? `Optimising ${pluralize(Math.max(processingCount, 1), 'file')}…`
        : 'No valid files are ready to add';

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      className="modal--upload"
      closeDisabled={committing}
    >
      <header className="upload__head">
        <div>
          <p className="eyebrow">Import</p>
          <h2 id={titleId} className="modal__title">
            Add media
          </h2>
          <p className="modal__copy modal__copy--tight">
            Validate and optimise for the 240 × 240 display before anything is saved to the simulator.
          </p>
        </div>
        <button
          type="button"
          className="btn btn--icon btn--ghost"
          onClick={onClose}
          disabled={committing}
          aria-label="Close upload dialog"
        >
          <Icon name="x" size={18} />
        </button>
      </header>

      <div className="upload__body">
        {probing ? (
          <div className="upload__checking" role="status">
            <span className="spinner" aria-hidden="true" />
            <div>
              <strong>Checking {pluralize(files.length, 'file')}…</strong>
              <p>Signature, decode, GIF structure, frame count and decoded memory are verified in your browser.</p>
            </div>
          </div>
        ) : entries.length === 0 ? (
          <div className="upload__empty">
            <Icon name="file" size={20} />
            <p>No files left to review.</p>
          </div>
        ) : (
          <ul className="upload__list">
            {entries.map((entry) => {
              const metadata = entry.metadata;
              const isValid = entry.stage === 'valid';
              const result = entry.result;
              const process = entry.process;
              const isProcessing = process.state === 'processing';
              const isDone = process.state === 'done' && Boolean(result);
              const processFailed = process.state === 'error' || process.state === 'cancelled';
              const quotaIssue = isValid && entry.include && result ? allocation.issues.get(entry.id) : undefined;
              const allowed = isValid && allocation.allowed.has(entry.id);
              const percent = Math.round(process.progress * 100);
              const compressionPct = result
                ? Math.round(Math.abs(result.compressionRatio) * 100)
                : 0;
              const rowClasses = [
                'upload-row',
                !isValid ? 'upload-row--invalid' : '',
                quotaIssue ? 'upload-row--warning' : '',
                processFailed ? 'upload-row--warning' : '',
              ]
                .filter(Boolean)
                .join(' ');
              const checkLabel = !entry.include
                ? 'Skip'
                : !isDone
                  ? 'Add'
                  : allowed
                    ? 'Add'
                    : 'No room';

              return (
                <li key={entry.id} className={rowClasses} data-testid="upload-row">
                  <div className="upload-row__thumb">
                    <Icon name={isValid ? 'library' : 'file'} size={20} />
                    {entry.previewUrl && (
                      <img
                        src={entry.previewUrl}
                        alt={`Preview of ${entry.name || entry.file.name}`}
                        onError={(event) => {
                          event.currentTarget.style.display = 'none';
                        }}
                      />
                    )}
                    {isValid && metadata?.kind === 'gif' && (
                      <span className="upload-row__gif" aria-hidden="true">
                        GIF
                      </span>
                    )}
                  </div>

                  <div className="upload-row__main">
                    {isValid ? (
                      <div className="upload-row__name">
                        <label className="sr-only" htmlFor={`upload-name-${entry.id}`}>
                          Name for {entry.file.name}
                        </label>
                        <input
                          id={`upload-name-${entry.id}`}
                          className="input input--sm"
                          value={entry.name}
                          maxLength={MAX_NAME_LENGTH}
                          onChange={(event) => renameEntry(entry.id, event.target.value)}
                          disabled={committing}
                          autoComplete="off"
                          spellCheck={false}
                        />
                      </div>
                    ) : (
                      <p className="upload-row__filename">{entry.name || entry.file.name}</p>
                    )}

                    {isValid && metadata ? (
                      <p className="upload-row__meta">{describeProbe(metadata)}</p>
                    ) : (
                      <p className="upload-row__meta">
                        {entry.file.name} · {formatBytes(entry.file.size)}
                      </p>
                    )}

                    {!isValid &&
                      entry.issues.map((issue) => (
                        <p key={issue} className="upload-row__issue" role="note">
                          <Icon name="alert" size={13} />
                          <span>{issue}</span>
                        </p>
                      ))}

                    {isValid && isProcessing && (
                      <div className="upload-row__progress" data-testid="upload-progress">
                        <div
                          className="progress progress--thin"
                          role="progressbar"
                          aria-label={`Optimising ${entry.name || entry.file.name}`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={percent}
                        >
                          <span style={{ width: `${percent}%` }} />
                        </div>
                        <p className="upload-row__progress-text">
                          <span className="spinner spinner--xs" aria-hidden="true" />
                          <span>{process.message}</span>
                          <span className="mono">{percent}%</span>
                        </p>
                      </div>
                    )}

                    {isValid && isDone && result && (
                      <>
                        <div className="upload-row__output" data-testid="upload-output">
                          <span className="upload-row__output-main">
                            <Icon name="sparkle" size={13} />
                            {KIND_LABEL[result.kind]} · {result.width} × {result.height} ·{' '}
                            {formatBytes(result.size)}
                          </span>
                          {result.passthrough ? (
                            <span className="chip chip--mono">Original kept</span>
                          ) : (
                            <span className="chip chip--mono">
                              {compressionPct}% {result.compressionRatio >= 0 ? 'smaller' : 'larger'}
                            </span>
                          )}
                          {!result.targetMet && (
                            <span className="chip chip--danger chip--mono">Over target</span>
                          )}
                        </div>
                        {result.gif && (
                          <p className="upload-row__output-sub">
                            {pluralize(result.gif.frameCount, 'frame')} ·{' '}
                            {formatDuration(result.gif.durationMs)} ·{' '}
                            {result.gif.effectiveFps.toFixed(1)} FPS ·{' '}
                            {formatGifLoop(result.gif.loopCount)}
                          </p>
                        )}
                        {(result.message || result.tradeoffs.length > 0) && (
                          <p
                            className={`upload-row__note${result.message ? ' upload-row__note--warning' : ''}`}
                            title={result.message ?? result.tradeoffs.join(' ')}
                          >
                            {result.message ?? result.tradeoffs.join(' ')}
                          </p>
                        )}
                      </>
                    )}

                    {isValid && processFailed && (
                      <p className="upload-row__issue upload-row__issue--warning" role="note">
                        <Icon name="alert" size={13} />
                        <span>{process.error ?? process.message}</span>
                        <button
                          type="button"
                          className="btn btn--ghost btn--xs"
                          onClick={() => handleRetry(entry.id)}
                          disabled={committing || running}
                        >
                          Retry
                        </button>
                      </p>
                    )}

                    {quotaIssue && (
                      <p className="upload-row__issue upload-row__issue--warning" role="note">
                        <Icon name="alert" size={13} />
                        <span>{quotaIssue} Uncheck another item to make room.</span>
                      </p>
                    )}
                  </div>

                  <div className="upload-row__side">
                    {isValid ? (
                      <label className="check" title="Include this file">
                        <input
                          type="checkbox"
                          checked={entry.include}
                          onChange={() => toggleInclude(entry.id)}
                          disabled={committing || isProcessing}
                          aria-label={`Include ${entry.name || entry.file.name}`}
                        />
                        <span className="check__box" aria-hidden="true">
                          <Icon name="check" size={12} />
                        </span>
                        <span className="check__label">{checkLabel}</span>
                      </label>
                    ) : (
                      <span className="chip chip--danger chip--mono">Blocked</span>
                    )}
                    <button
                      type="button"
                      className="btn btn--icon btn--ghost btn--xs"
                      onClick={() => removeEntry(entry.id)}
                      disabled={committing || isProcessing}
                      aria-label={`Remove ${entry.name || entry.file.name} from this upload`}
                      title="Remove from list"
                    >
                      <Icon name="x" size={15} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {!probing && entries.length > 0 && (
          <div className="upload__summary" aria-live="polite">
            <div className="upload__summary-row">
              <span>
                {summaryLead}
                {processingCount > 0 && allocation.count > 0 ? ` · ${processingCount} optimising` : ''}
                {failedCount > 0 ? ` · ${failedCount} failed` : ''}
                {quotaBlocked > 0 ? ` · ${quotaBlocked} won't fit` : ''}
                {invalidCount > 0 ? ` · ${invalidCount} blocked` : ''}
              </span>
              <span className="mono">
                {formatBytes(remainingBytes)} free · {remainingSlots} slots left
              </span>
            </div>
            <div className="progress progress--thin" aria-hidden="true">
              <span
                style={{
                  width: `${Math.min(100, ((snapshot.device.storage.usedBytes + allocation.totalBytes) / snapshot.device.storage.totalBytes) * 100)}%`,
                }}
              />
            </div>
          </div>
        )}

        {submitError && (
          <p className="upload__error" role="alert">
            <Icon name="alert" size={15} />
            <span>{submitError}</span>
          </p>
        )}
      </div>

      <footer className="upload__foot">
        <p className="upload__foot-note">
          <Icon name="info" size={14} />
          <span>
            Sources stay in this tab · JPG, PNG, GIF up to 20 MB · output 240 × 240, up to 512 KB
          </span>
        </p>
        <div className="upload__foot-actions">
          {running && (
            <button
              type="button"
              className="btn btn--ghost"
              onClick={handleStop}
              data-testid="upload-cancel-processing"
            >
              Stop optimizing
            </button>
          )}
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={committing}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void handleCommit()}
            disabled={probing || committing || running || allocation.count === 0}
            data-testid="upload-add-button"
          >
            {(committing || running) && <span className="spinner spinner--sm" aria-hidden="true" />}
            {buttonLabel}
          </button>
        </div>
      </footer>
    </Modal>
  );
}
