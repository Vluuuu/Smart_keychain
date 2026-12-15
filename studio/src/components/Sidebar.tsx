import type { AppRoute } from '../app/routing';
import { useStudio } from '../app/StudioContext';
import { STUDIO_VERSION } from '../domain/constants';
import { formatMegabytes, percent } from '../domain/format';
import { Brand } from './Brand';
import { Icon } from './Icon';
import { NAV_ITEMS } from './navItems';

interface SidebarProps {
  route: AppRoute;
}

export function Sidebar({ route }: SidebarProps) {
  const { snapshot } = useStudio();
  const { media, device } = snapshot;
  const isDevice = device.transport === 'device';
  const pct = percent(device.storage.usedBytes, device.storage.totalBytes);

  return (
    <aside className="sidebar" aria-label="Primary navigation">
      <a className="sidebar__brand" href="#/overview" aria-label="VLUU Studio home">
        <Brand />
      </a>

      <nav className="sidebar__nav" aria-label="Studio sections">
        <p className="eyebrow nav-label">Workspace</p>
        <ul className="nav-list">
          {NAV_ITEMS.map((item) => {
            const active = route.name === item.name;
            return (
              <li key={item.name}>
                <a
                  className={`nav-item${active ? ' is-active' : ''}`}
                  href={item.hash}
                  aria-current={active ? 'page' : undefined}
                >
                  <Icon name={item.icon} size={18} />
                  <span>{item.label}</span>
                  {item.name === 'library' && (
                    <span className="nav-item__count mono" aria-label={`${media.length} items`}>
                      {media.length}
                    </span>
                  )}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="sidebar__spacer" />

      <div className="side-device" aria-label={isDevice ? 'Device summary' : 'Simulated device summary'}>
        <div className="side-device__head">
          <span className="eyebrow">{isDevice ? 'VLUU device' : 'Virtual device'}</span>
          <span className="chip chip--accent chip--mono">
            <span className="status-dot" aria-hidden="true" />
            {isDevice ? 'AP' : 'Sim'}
          </span>
        </div>
        <p className="side-device__id mono">{device.id}</p>
        <div
          className="progress progress--thin"
          role="progressbar"
          aria-label={isDevice ? 'Device storage used' : 'Simulated storage used'}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
        >
          <span style={{ width: `${pct}%` }} />
        </div>
        <div className="side-device__row mono">
          <span>
            {formatMegabytes(device.storage.usedBytes)} / {formatMegabytes(device.storage.totalBytes)}
          </span>
          <span>{pct}%</span>
        </div>
        <p className="side-device__note">
          <Icon name={isDevice ? 'wifi' : 'info'} size={13} />
          {isDevice ? `Local AP · ${device.targetAddress}` : 'Hardware not connected'}
        </p>
      </div>

      <footer className="sidebar__foot">
        <span>Studio v{STUDIO_VERSION}</span>
        <span className="mono">{isDevice ? `FW ${device.firmwareVersion}` : 'M1 · Simulator'}</span>
      </footer>
    </aside>
  );
}
