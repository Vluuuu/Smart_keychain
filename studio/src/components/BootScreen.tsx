import { BrandMark } from './Brand';
import { Icon } from './Icon';

interface BootScreenProps {
  error?: string | null;
  busy?: boolean;
  onRetry?: () => void;
  onReset?: () => void;
}

export function BootScreen({ error = null, busy = false, onRetry, onReset }: BootScreenProps) {
  const failed = Boolean(error);

  return (
    <div className="boot">
      <div className={`boot__card${failed ? ' boot__card--error' : ''}`} role={failed ? 'alert' : 'status'}>
        <span className="boot__mark" aria-hidden="true">
          <BrandMark size={28} />
        </span>

        {failed ? (
          <>
            <p className="eyebrow">VLUU Studio</p>
            <h1>Simulator could not start</h1>
            <p className="boot__copy">{error}</p>
            <div className="boot__actions">
              <button type="button" className="btn btn--primary" onClick={onRetry} disabled={busy}>
                <Icon name="refresh" size={16} />
                Try again
              </button>
              {onReset && (
                <button type="button" className="btn btn--secondary" onClick={onReset} disabled={busy}>
                  {busy ? 'Resetting…' : 'Reset local data'}
                </button>
              )}
            </div>
            <p className="boot__fine">
              Resetting clears only this browser origin&apos;s simulated VLUU data and restores the demo library.
            </p>
          </>
        ) : (
          <>
            <p className="eyebrow">VLUU Studio</p>
            <h1>Starting simulator</h1>
            <p className="boot__copy">Preparing the virtual keychain and its browser-local library.</p>
            <div className="boot__loader" aria-hidden="true">
              <span />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
