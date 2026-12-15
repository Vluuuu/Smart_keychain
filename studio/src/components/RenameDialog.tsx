import { useEffect, useId, useState, type FormEvent } from 'react';
import { MAX_NAME_LENGTH } from '../domain/constants';
import { Modal } from './Modal';

interface RenameDialogProps {
  open: boolean;
  currentName: string;
  busy?: boolean;
  onClose: () => void;
  onSubmit: (name: string) => Promise<boolean>;
}

export function RenameDialog({ open, currentName, busy = false, onClose, onSubmit }: RenameDialogProps) {
  const titleId = useId();
  const inputId = useId();
  const [name, setName] = useState(currentName);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setName(currentName);
      setError(null);
      setSubmitting(false);
    }
  }, [open, currentName]);

  const pending = busy || submitting;
  const trimmed = name.replace(/\s+/g, ' ').trim();

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    if (trimmed.length === 0) {
      setError('Enter a name for this media item.');
      return;
    }
    if (trimmed.length > MAX_NAME_LENGTH) {
      setError(`Keep the name to ${MAX_NAME_LENGTH} characters or fewer.`);
      return;
    }
    if (trimmed === currentName) {
      onClose();
      return;
    }
    setSubmitting(true);
    setError(null);
    const ok = await onSubmit(trimmed);
    setSubmitting(false);
    if (ok) onClose();
    else setError('The name could not be saved. Try again.');
  };

  return (
    <Modal open={open} onClose={onClose} labelledBy={titleId} className="modal--form" closeDisabled={pending}>
      <form onSubmit={(event) => void handleSubmit(event)} noValidate>
        <p className="eyebrow">Media library</p>
        <h2 id={titleId} className="modal__title">
          Rename media
        </h2>
        <div className="field">
          <label className="field__label" htmlFor={inputId}>
            Display name
          </label>
          <input
            id={inputId}
            className={`input${error ? ' input--invalid' : ''}`}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              if (error) setError(null);
            }}
            maxLength={MAX_NAME_LENGTH}
            autoComplete="off"
            spellCheck={false}
            data-autofocus
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `${inputId}-error` : `${inputId}-hint`}
            disabled={pending}
          />
          {error ? (
            <p id={`${inputId}-error`} className="field__error" role="alert">
              {error}
            </p>
          ) : (
            <p id={`${inputId}-hint`} className="field__hint">
              Shown in the library and on the device panel.
            </p>
          )}
          <p className="field__count" aria-hidden="true">
            {trimmed.length}/{MAX_NAME_LENGTH}
          </p>
        </div>
        <div className="modal__actions">
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={pending}>
            Cancel
          </button>
          <button type="submit" className="btn btn--primary" disabled={pending || trimmed.length === 0}>
            {pending ? 'Saving…' : 'Save name'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
