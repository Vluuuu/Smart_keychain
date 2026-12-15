import { useId } from 'react';
import { useStudio } from '../app/StudioContext';
import { formatBytes, formatDuration, formatMegabytes, kindLabel, percent } from '../domain/format';
import { DeviceMockup } from './DeviceMockup';
import { Icon } from './Icon';

interface DevicePanelProps {
  asleep: boolean;
  onWake: () => void;
  onPrev: () => void;
  onNext: () => void;
  onToggleSlideshow: () => void;
  onOpenSettings?: () => void;
  onClose?: () => void;
  variant?: 'rail' | 'inline' | 'drawer';
  titleId?: string;
}

export function DevicePanel({
  asleep,
  onWake,
  onPrev,
  onNext,
  onToggleSlideshow,
  onOpenSettings,
  onClose,
  variant = 'rail',
  titleId,
}: DevicePanelProps) {
  const { snapshot } = useStudio();
  const autoId = useId();
  const headingId = titleId ?? autoId;

  const { media, activeId, settings, device } = snapshot;
  const isDevice = device.transport === 'device';
  const activeIndex = media.findIndex((item) => item.id === activeId);
  const active = activeIndex >= 0 ? (media[activeIndex] ?? null) : null;
  const used = device.storage.usedBytes;
  const total = device.storage.totalBytes;
  const pct = percent(used, total);
  const slideshowAvailable = media.length >= 2;
  const slideshowOn = settings.slideshowEnabled && slideshowAvailable;

  return (
    <section
      className={`device-panel device-panel--${variant}`}
      aria-label={isDevice ? 'Connected VLUU device' : 'Virtual device'}
    >
      <header className="device-panel__head">
        <div>
          <p className="eyebrow">{isDevice ? 'VLUU device' : 'Virtual device'}</p>
          <h2 id={headingId} className="device-panel__title">
            Live preview
          </h2>
        </div>
        <div className="device-panel__head-actions">
          <span className="chip chip--accent chip--mono">
            <span className="status-dot" aria-hidden="true" />
            {isDevice ? 'Local AP' : 'Simulated'}
          </span>
          {onClose && (
            <button
              type="button"
              className="btn btn--icon btn--ghost btn--sm"
              onClick={onClose}
              aria-label="Close device preview"
            >
              <Icon name="x" size={17} />
            </button>
          )}
        </div>
      </header>

      <div className="device-stage">
        <DeviceMockup
          active={active}
          asleep={asleep}
          brightness={settings.brightness}
          onWake={onWake}
          onPrev={onPrev}
          onNext={onNext}
        />
      </div>

      <div className="device-panel__body">
        <div className="now-playing">
          <div className="now-playing__text">
            <p className="eyebrow">Now showing</p>
            <p className="now-playing__name">{active ? active.name : 'Nothing selected'}</p>
            <p className="now-playing__meta">
              {active
                ? `${kindLabel(active.kind)} · 240 × 240${active.gif ? ` · ${formatDuration(active.gif.durationMs)}` : ''} · ${formatBytes(active.size)}`
                : 'Add media to light up the screen'}
            </p>
          </div>
          {media.length > 0 && (
            <span className="now-playing__count mono">
              {activeIndex >= 0 ? activeIndex + 1 : 1} / {media.length}
            </span>
          )}
        </div>

        <div className="transport" role="group" aria-label="Playback controls">
          <button
            type="button"
            className="transport__btn"
            onClick={onPrev}
            aria-label="Previous media"
            title="Previous media (←)"
          >
            <Icon name="chevronLeft" size={20} />
          </button>
          <button
            type="button"
            className={`transport__btn transport__btn--main${slideshowOn ? ' is-on' : ''}`}
            onClick={onToggleSlideshow}
            aria-label={slideshowOn ? 'Pause slideshow' : 'Play slideshow'}
            aria-pressed={slideshowOn}
            title={
              slideshowAvailable
                ? 'Toggle slideshow (Space)'
                : 'Add at least two media items to use slideshow'
            }
            disabled={!slideshowAvailable}
          >
            <Icon name={slideshowOn ? 'pause' : 'play'} size={17} />
            <span>{slideshowOn ? 'Slideshow on' : 'Slideshow off'}</span>
          </button>
          <button
            type="button"
            className="transport__btn"
            onClick={onNext}
            aria-label="Next media"
            title="Next media (→)"
          >
            <Icon name="chevronRight" size={20} />
          </button>
        </div>

        {asleep && (
          <p className="device-panel__hint" role="status">
            <Icon name="moon" size={13} />
            <span>Screen asleep. Tap the display or press a key to wake.</span>
          </p>
        )}

        <div className="device-facts">
          <div className="fact">
            <div className="fact__row">
              <span className="eyebrow">{isDevice ? 'Device storage' : 'Simulated storage'}</span>
              <span className="mono fact__value">
                {formatMegabytes(used)} / {formatMegabytes(total)}
              </span>
            </div>
            <div
              className="progress"
              role="progressbar"
              aria-label={isDevice ? 'Device storage used' : 'Simulated storage used'}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
            >
              <span style={{ width: `${pct}%` }} />
            </div>
          </div>

          <div className="fact-grid">
            <div>
              <span className="eyebrow">AP target</span>
              <span className="fact__strong mono">{device.ssid}</span>
            </div>
            <div>
              <span className="eyebrow">Address</span>
              <span className="fact__strong mono">{device.targetAddress}</span>
            </div>
          </div>
        </div>

        <div className="device-panel__foot">
          <span className="key-hint">
            <kbd>←</kbd>
            <kbd>→</kbd> Navigate
          </span>
          <span className="key-hint">
            <kbd>Space</kbd> Slideshow
          </span>
          {onOpenSettings && (
            <button type="button" className="link-btn" onClick={onOpenSettings}>
              Settings
              <Icon name="arrowRight" size={13} />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
