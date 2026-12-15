import type { GatewayKind } from '../transport/types';
import { BrandMark } from './Brand';
import { Icon } from './Icon';

interface BootScreenProps {
  kind?: GatewayKind;
  error?: string | null;
  busy?: boolean;
  onRetry?: () => void;
  onReset?: () => void;
}

export function BootScreen({
  kind = 'simulator',
  error = null,
  busy = false,
  onRetry,
  onReset,
}: BootScreenProps) {
  const failed = Boolean(error);
  const isDevice = kind === 'device';

  return (
    <div className="boot">
      <div className={`boot__card${failed ? ' boot__card--error' : ''}`} role={failed ? 'alert' : 'status'}>
        <span className="boot__mark" aria-hidden="true">
          <BrandMark size={28} />
        </span>

        {failed ? (
          <>
            <p className="eyebrow">VLUU Studio</p>
            <h1>{isDevice ? 'Could not reach VLUU device' : 'Simulator could not start'}</h1>
            <p className="boot__copy">{error}</p>
            <div className="boot__actions">
              <button type="button" className="btn btn--primary" onClick={onRetry} disabled={busy}>
                <Icon name="refresh" size={16} />
                Try again
              </button>
              {onReset && !isDevice && (
                <button type="button" className="btn btn--secondary" onClick={onReset} disabled={busy}>
                  {busy ? 'Resetting…' : 'Reset local data'}
                </button>
              )}
            </div>
            <p className="boot__fine">
              {isDevice
                ? 'Hold Button 2 on VLUU to enable Wi-Fi, join the VLUU-XXXX network, then open http://192.168.4.1 with mobile data disabled if needed.'
                : "Resetting clears only this browser origin's simulated VLUU data and restores the demo library."}
            </p>
          </>
        ) : (
          <>
            <p className="eyebrow">VLUU Studio</p>
            <h1>{isDevice ? 'Connecting to VLUU' : 'Starting simulator'}</h1>
            <p className="boot__copy">
              {isDevice
                ? 'Reading device state and stored media over the local Wi-Fi AP.'
                : 'Preparing the virtual keychain and its browser-local library.'}
            </p>
            <div className="boot__loader" aria-hidden="true">
              <span />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
