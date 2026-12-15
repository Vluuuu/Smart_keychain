import type { AppRoute } from '../app/routing';
import { ROUTE_META } from '../app/routing';
import { useStudio } from '../app/StudioContext';
import { Brand } from './Brand';
import { Icon } from './Icon';

interface TopbarProps {
  route: AppRoute;
  showBrand: boolean;
  showDeviceButton: boolean;
  onOpenDevice: () => void;
  onAddMedia: () => void;
}

export function Topbar({
  route,
  showBrand,
  showDeviceButton,
  onOpenDevice,
  onAddMedia,
}: TopbarProps) {
  const { snapshot } = useStudio();
  const isDevice = snapshot.device.transport === 'device';
  const meta = ROUTE_META.find((item) => item.name === route.name);

  return (
    <header className="topbar">
      <div className="topbar__left">
        {showBrand ? (
          <a className="topbar__brand" href="#/overview" aria-label="VLUU Studio home">
            <Brand compact />
          </a>
        ) : (
          <nav className="crumbs" aria-label="Breadcrumb">
            <span className="crumbs__root">VLUU Studio</span>
            <Icon name="chevronRight" size={13} />
            <span className="crumbs__current">{meta?.title ?? 'Overview'}</span>
          </nav>
        )}
      </div>

      <div className="topbar__actions">
        <span
          className="conn-pill"
          title={
            isDevice
              ? `Connected to ${snapshot.device.ssid} (${snapshot.device.targetAddress})`
              : 'Connected to the browser-local simulator'
          }
        >
          <span className="conn-pill__dot" aria-hidden="true" />
          <span>{isDevice ? snapshot.device.ssid : 'Simulator'}</span>
          <span className="conn-pill__sub">
            {isDevice ? `· ${snapshot.device.targetAddress}` : '· local'}
          </span>
        </span>

        {showDeviceButton && (
          <button
            type="button"
            className="btn btn--secondary btn--sm topbar__device"
            onClick={onOpenDevice}
            aria-label="Open virtual device"
          >
            <Icon name="device" size={16} />
            <span className="topbar__device-label">Device</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn--primary btn--sm topbar__add"
          onClick={onAddMedia}
          aria-label="Add media"
        >
          <Icon name="plus" size={16} />
          <span className="topbar__add-label">Add media</span>
        </button>
      </div>
    </header>
  );
}
