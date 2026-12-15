import type { ReactNode } from 'react';
import type { NavigateOptions } from '../app/routing';
import { useStudio } from '../app/StudioContext';
import { Icon, type IconName } from '../components/Icon';
import { MediaThumb } from '../components/MediaThumb';
import {
  formatBytes,
  formatDuration,
  formatGifLoop,
  formatMegabytes,
  kindLabel,
  percent,
  pluralize,
} from '../domain/format';
import type { RouteName } from '../domain/types';

interface OverviewPageProps {
  navigate: (name: RouteName, options?: NavigateOptions) => void;
  onAddMedia: () => void;
  onDeviceActivity: () => void;
  inlineDevice: ReactNode | null;
}

interface StatusRow {
  icon: IconName;
  label: string;
  value: string;
  tag: string;
  tone?: 'accent';
}

export function OverviewPage({
  navigate,
  onAddMedia,
  onDeviceActivity,
  inlineDevice,
}: OverviewPageProps) {
  const { snapshot, actions } = useStudio();
  const { media, activeId, settings, device } = snapshot;
  const isDevice = device.transport === 'device';
  const caps = device.capabilities;

  const active = media.find((item) => item.id === activeId) ?? media[0] ?? null;
  const counts = {
    jpeg: media.filter((item) => item.kind === 'jpeg').length,
    png: media.filter((item) => item.kind === 'png').length,
    gif: media.filter((item) => item.kind === 'gif').length,
  };
  const used = device.storage.usedBytes;
  const total = device.storage.totalBytes;
  const usedPct = percent(used, total);
  const slideshowOn = settings.slideshowEnabled && media.length >= 2;
  const recent = media.slice(0, 4);

  const statusRows: StatusRow[] = isDevice
    ? [
        {
          icon: 'wifi',
          label: 'Transport',
          value: `Local AP · ${device.ssid} (${device.targetAddress})`,
          tag: 'Connected',
          tone: 'accent',
        },
        {
          icon: 'device',
          label: 'Firmware',
          value: `v${device.firmwareVersion} · API v1`,
          tag: 'M3',
        },
        {
          icon: 'monitor',
          label: 'Display & backlight',
          value: caps?.backlightPwmVerified
            ? '240 × 240 ST7789VW · PWM verified'
            : '240 × 240 ST7789VW · backlight PWM unverified',
          tag: caps?.displayInitialized ? 'Ready' : 'Pending',
        },
        {
          icon: 'hardDrive',
          label: 'Memory',
          value: caps
            ? `${caps.psramAvailable ? `PSRAM ${formatMegabytes(caps.psramBytes)}` : 'No PSRAM'} · Flash ${formatMegabytes(caps.flashBytes)}`
            : 'Reported at boot',
          tag: caps?.psramAvailable ? 'PSRAM' : 'RAM',
        },
        {
          icon: 'info',
          label: 'Battery telemetry',
          value: 'Not reported (battery sensor unverified in M3)',
          tag: 'N/A',
        },
      ]
    : [
        {
          icon: 'layers',
          label: 'Transport',
          value: 'Simulator · browser-local storage',
          tag: 'Active',
          tone: 'accent',
        },
        {
          icon: 'monitor',
          label: 'Display target',
          value: '240 × 240 · ST7789VW (unverified)',
          tag: 'Spec',
        },
        {
          icon: 'device',
          label: 'Firmware',
          value: `${device.firmwareVersion} · not flashed`,
          tag: 'M3',
        },
        {
          icon: 'wifi',
          label: 'Wi-Fi AP',
          value: `${device.ssid} → ${device.targetAddress}`,
          tag: 'Off',
        },
        {
          icon: 'hardDrive',
          label: 'Hardware',
          value: 'Not connected',
          tag: 'M4',
        },
      ];

  const showMedia = (id: string) => {
    onDeviceActivity();
    void actions.setActiveMedia(id);
  };

  return (
    <div className="page page--overview">
      <header className="page-head">
        <p className="eyebrow">Overview</p>
        <h1>Your VLUU, at a glance.</h1>
        <p className="page-sub">
          {isDevice
            ? `Connected directly to ${device.ssid} at http://${device.targetAddress}. No internet or cloud service is used.`
            : 'A local media keychain that plays on its own. This build runs against a simulated device in your browser — no hardware is connected.'}
        </p>
      </header>

      <div className="callout" role="note">
        <span className="callout__icon" aria-hidden="true">
          <Icon name={isDevice ? 'wifi' : 'info'} size={16} />
        </span>
        <p>
          {isDevice ? (
            <>
              <strong>Local AP session.</strong> Changes are written directly to LittleFS and NVS on{' '}
              {device.id}. Hold Button 2 on the device to disable Wi-Fi when finished.
            </>
          ) : (
            <>
              <strong>Simulator mode.</strong> Media, edits and settings stay in this browser. Real
              ESP32-S3 transport and firmware arrive in M3.
            </>
          )}
        </p>
        <span className="chip chip--mono callout__chip">
          {isDevice ? `${device.ssid} · Local` : 'Hardware not connected'}
        </span>
      </div>

      {inlineDevice && <div className="overview-device">{inlineDevice}</div>}

      <section className="stat-grid" aria-label="Library summary">
        <article className="card stat-card">
          <div className="stat-card__top">
            <span className="eyebrow">In library</span>
            <span className="stat-card__icon" aria-hidden="true">
              <Icon name="library" size={17} />
            </span>
          </div>
          <p className="stat-card__value">{media.length}</p>
          <p className="stat-card__sub">
            {media.length === 0
              ? 'No media yet'
              : `JPG ${counts.jpeg} · PNG ${counts.png} · GIF ${counts.gif}`}
          </p>
        </article>

        <article className="card stat-card">
          <div className="stat-card__top">
            <span className="eyebrow">{isDevice ? 'Device storage' : 'Simulated storage'}</span>
            <span className="stat-card__icon" aria-hidden="true">
              <Icon name="hardDrive" size={17} />
            </span>
          </div>
          <p className="stat-card__value">{usedPct}%</p>
          <div
            className="progress"
            role="progressbar"
            aria-label={isDevice ? 'Device storage used' : 'Simulated storage used'}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={usedPct}
          >
            <span style={{ width: `${usedPct}%` }} />
          </div>
          <p className="stat-card__sub">
            {formatMegabytes(used)} of {formatMegabytes(total)} used
          </p>
        </article>

        <article className="card stat-card">
          <div className="stat-card__top">
            <span className="eyebrow">Playback</span>
            <span className="stat-card__icon" aria-hidden="true">
              <Icon name={slideshowOn ? 'play' : 'clock'} size={17} />
            </span>
          </div>
          <p className="stat-card__value">{slideshowOn ? `${settings.slideshowIntervalSec}s loop` : 'Manual'}</p>
          <p className="stat-card__sub">
            {slideshowOn
              ? `Slideshow across ${pluralize(media.length, 'item')}`
              : media.length >= 2
                ? 'Use the keys or panel to browse'
                : 'Add two items to enable slideshow'}
          </p>
        </article>
      </section>

      <section className="card now-card" aria-label="Now showing">
        {active ? (
          <>
            <div className="now-card__visual">
              <MediaThumb item={active} alt={`${active.name} preview`} className="now-card__thumb" loading="eager" />
              <span className="badge badge--active">
                <span className="status-dot" aria-hidden="true" />
                On device
              </span>
            </div>
            <div className="now-card__content">
              <p className="eyebrow">Now showing</p>
              <h2 className="now-card__title">{active.name}</h2>
              <div className="now-card__chips">
                <span className="chip chip--mono">{kindLabel(active.kind)}</span>
                <span className="chip chip--mono">240 × 240</span>
                {active.gif && (
                  <span className="chip chip--mono">
                    {pluralize(active.gif.frameCount, 'frame')}
                    {active.gif.durationMs > 0 ? ` · ${formatDuration(active.gif.durationMs)}` : ''}
                    {` · ${formatGifLoop(active.gif.loopCount)}`}
                  </span>
                )}
                <span className="chip chip--mono">{formatBytes(active.size)}</span>
              </div>
              <p className="now-card__copy">
                {active.gif
                  ? 'Animated GIF plays natively in the simulator. Frame timing and loop count come straight from the file.'
                  : 'Raster media is displayed letterboxed inside the 240 × 240 screen. Use the editor to export a square device copy.'}
              </p>
              <div className="now-card__actions">
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => navigate('editor', { mediaId: active.id })}
                >
                  <Icon name="editor" size={16} />
                  Edit media
                </button>
                <button type="button" className="btn btn--secondary" onClick={() => navigate('library')}>
                  Open library
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="empty-state empty-state--inline">
            <span className="empty-state__icon" aria-hidden="true">
              <Icon name="library" size={22} />
            </span>
            <h2 className="empty-state__title">Nothing on the device yet</h2>
            <p className="empty-state__copy">
              Add a JPG, PNG or animated GIF, preview it, then send it to the virtual 240 × 240 screen.
            </p>
            <button type="button" className="btn btn--primary" onClick={onAddMedia}>
              <Icon name="plus" size={16} />
              Add your first media
            </button>
          </div>
        )}
      </section>

      <div className="overview-lower">
        <section className="card panel-card" aria-label="Library preview">
          <header className="panel-card__head">
            <div>
              <p className="eyebrow">Library</p>
              <h2 className="panel-card__title">Quick picks</h2>
            </div>
            <button type="button" className="link-btn" onClick={() => navigate('library')}>
              View all
              <Icon name="arrowRight" size={13} />
            </button>
          </header>

          {recent.length > 0 ? (
            <div className="recent-grid">
              {recent.map((item) => {
                const isActive = item.id === active?.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`recent-item${isActive ? ' is-active' : ''}`}
                    onClick={() => showMedia(item.id)}
                    aria-pressed={isActive}
                    aria-label={`Show ${item.name} on device`}
                  >
                    <MediaThumb item={item} alt="" className="recent-item__thumb" loading="lazy" />
                    <span className="recent-item__text">
                      <span className="recent-item__name">{item.name}</span>
                      <span className="recent-item__meta mono">
                        {kindLabel(item.kind)} · {formatBytes(item.size)}
                      </span>
                    </span>
                    {isActive && (
                      <span className="recent-item__check" aria-hidden="true">
                        <Icon name="check" size={13} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="panel-empty">
              <p>No media in the library yet.</p>
              <button type="button" className="btn btn--secondary btn--sm" onClick={onAddMedia}>
                <Icon name="plus" size={15} />
                Add your first media
              </button>
            </div>
          )}
        </section>

        <section className="card panel-card" aria-label="System status">
          <header className="panel-card__head">
            <div>
              <p className="eyebrow">This build</p>
              <h2 className="panel-card__title">System status</h2>
            </div>
            <span className="chip chip--mono">{isDevice ? 'M3' : 'M1'}</span>
          </header>

          <ul className="status-list">
            {statusRows.map((row) => (
              <li key={row.label} className="status-row">
                <span className="status-row__icon" aria-hidden="true">
                  <Icon name={row.icon} size={15} />
                </span>
                <span className="status-row__text">
                  <span className="status-row__label">{row.label}</span>
                  <span className="status-row__value">{row.value}</span>
                </span>
                <span className={`chip chip--mono${row.tone === 'accent' ? ' chip--accent' : ''}`}>
                  {row.tag}
                </span>
              </li>
            ))}
          </ul>
          <p className="panel-card__note">
            {isDevice
              ? 'Capabilities come directly from firmware. Unverified hardware metrics (such as battery %) are never fabricated.'
              : 'Simulator figures are policy defaults, not measurements. No physical data is reported.'}
          </p>
        </section>
      </div>
    </div>
  );
}
