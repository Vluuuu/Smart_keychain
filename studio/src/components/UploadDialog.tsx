import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useStudio } from '../app/StudioContext';
import {
  allocateUploads,
  revokeStagedPreviews,
  stageFiles,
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

export function UploadDialog({ open, files, onClose }: UploadDialogProps) {
  const { snapshot, actions } = useStudio();
  const { notify } = actions;
  const titleId = useId();
  const [entries, setEntries] = useState<StagedUpload[]>([]);
  const entriesRef = useRef<StagedUpload[]>([]);
  const [probing, setProbing] = useState(true);
  const [committing, setCommitting] = useState(false);
  const [progress, setProgress] = useState<Progress>({ done: 0, total: 0 });
  const [submitError, setSubmitError] = useState<string | null>(null);

  const updateEntries = useCallback((next: StagedUpload[]) => {
    entriesRef.current = next;
    setEntries(next);
  }, []);

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    setProbing(true);
    setCommitting(false);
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
    });

    return () => {
      cancelled = true;
      const current = entriesRef.current;
      entriesRef.current = [];
      revokeStagedPreviews(current);
    };
  }, [open, files, updateEntries]);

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
  const quotaBlocked = entries.filter(
    (entry) => entry.stage === 'valid' && entry.include && allocation.issues.has(entry.id),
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

  const handleCommit = async () => {
    if (committing || probing) return;

    const selected = entries.filter(
      (entry) => entry.stage === 'valid' && entry.metadata && allocation.allowed.has(entry.id),
    );
    if (selected.length === 0) return;

    setCommitting(true);
    setSubmitError(null);
    setProgress({ done: 0, total: selected.length });

    const addedIds = new Set<string>();
    let failed = 0;

    for (let index = 0; index < selected.length; index += 1) {
      const entry = selected[index];
      if (!entry?.metadata) continue;
      setProgress({ done: index, total: selected.length });

      const fallbackName = entry.file.name.replace(/\.[^.]+$/, '') || 'Untitled';
      const cleanName = entry.name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH) || fallbackName;

      const ok = await actions.addMedia({
        name: cleanName,
        fileName: entry.file.name,
        kind: entry.metadata.kind,
        mimeType: entry.metadata.mimeType,
        width: entry.metadata.width,
        height: entry.metadata.height,
        blob: entry.file,
        ...(entry.metadata.gif ? { gif: entry.metadata.gif } : {}),
      });
      if (ok) addedIds.add(entry.id);
      else failed += 1;
    }

    setCommitting(false);

    if (failed === 0) {
      notify(
        `${pluralize(addedIds.size, 'item')} added to the simulator library.`,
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

  const buttonLabel = committing
    ? `Adding ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`
    : allocation.count > 0
      ? `Add ${pluralize(allocation.count, 'item')} · ${formatBytes(allocation.totalBytes)}`
      : 'Nothing to add';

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
            Preview and validate before anything is saved to the simulator.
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
              <p>Signature, decode, GIF structure and size are verified in your browser.</p>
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
              const quotaIssue = isValid && entry.include ? allocation.issues.get(entry.id) : undefined;
              const allowed = isValid && allocation.allowed.has(entry.id);
              const rowClasses = [
                'upload-row',
                !isValid ? 'upload-row--invalid' : '',
                quotaIssue ? 'upload-row--warning' : '',
              ]
                .filter(Boolean)
                .join(' ');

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
                          disabled={committing}
                          aria-label={`Include ${entry.name || entry.file.name}`}
                        />
                        <span className="check__box" aria-hidden="true">
                          <Icon name="check" size={12} />
                        </span>
                        <span className="check__label">
                          {allowed ? 'Add' : entry.include ? 'No room' : 'Skip'}
                        </span>
                      </label>
                    ) : (
                      <span className="chip chip--danger chip--mono">Blocked</span>
                    )}
                    <button
                      type="button"
                      className="btn btn--icon btn--ghost btn--xs"
                      onClick={() => removeEntry(entry.id)}
                      disabled={committing}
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
                {allocation.count > 0
                  ? `${allocation.count} of ${pluralize(validCount, 'valid file')} ready to add`
                  : 'No valid files are ready to add'}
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
          <span>Simulator storage · JPG, PNG, GIF · up to {formatBytes(snapshot.device.storage.totalBytes)} total</span>
        </p>
        <div className="upload__foot-actions">
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={committing}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void handleCommit()}
            disabled={probing || committing || allocation.count === 0}
            data-testid="upload-add-button"
          >
            {committing && <span className="spinner spinner--sm" aria-hidden="true" />}
            {buttonLabel}
          </button>
        </div>
      </footer>
    </Modal>
  );
}
