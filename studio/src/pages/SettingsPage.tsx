import { useId, useState, type CSSProperties } from 'react';
import { useStudio } from '../app/StudioContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Icon, type IconName } from '../components/Icon';
import { SegmentedControl } from '../components/SegmentedControl';
import { Switch } from '../components/Switch';
import {
  FACTORY_RESET_TOKEN,
  MAX_BRIGHTNESS,
  MIN_BRIGHTNESS,
  SLEEP_OPTIONS,
  SLIDESHOW_OPTIONS,
} from '../domain/constants';
import { formatBytes, formatMegabytes, percent, pluralize } from '../domain/format';
import type { SleepTimeoutSec, SlideshowIntervalSec } from '../domain/types';

const INTERVAL_OPTIONS = SLIDESHOW_OPTIONS.map((value) => ({ value, label: `${value}s` }));

interface CardHeadProps {
  icon: IconName;
  title: string;
  description: string;
}

function SettingsCardHead({ icon, title, description }: CardHeadProps) {
  return (
    <header className="settings-card__head">
      <span className="settings-card__icon" aria-hidden="true">
        <Icon name={icon} size={17} />
      </span>
      <div>
        <h2 className="settings-card__title">{title}</h2>
        <p className="settings-card__desc">{description}</p>
      </div>
    </header>
  );
}

export function SettingsPage() {
  const { snapshot, actions } = useStudio();
  const { notify } = actions;
  const { settings, media, device } = snapshot;
  const isDevice = device.transport === 'device';
  const caps = device.capabilities;
  const brightnessId = useId();
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');

  const used = device.storage.usedBytes;
  const total = device.storage.totalBytes;
  const usedPct = percent(used, total);
  const remaining = Math.max(0, total - used);
  const slideshowAvailable = media.length >= 2;
  const slideshowOn = settings.slideshowEnabled && slideshowAvailable;

  const counts = {
    jpeg: media.filter((item) => item.kind === 'jpeg').length,
    png: media.filter((item) => item.kind === 'png').length,
    gif: media.filter((item) => item.kind === 'gif').length,
  };

  const brightnessFill =
    ((settings.brightness - MIN_BRIGHTNESS) / (MAX_BRIGHTNESS - MIN_BRIGHTNESS)) * 100;
  const brightnessStyle = { '--fill': `${brightnessFill}%` } as CSSProperties;

  const handleReset = async () => {
    if (resetting) return;
    if (isDevice && resetConfirmText.trim() !== FACTORY_RESET_TOKEN) {
      notify(`Type ${FACTORY_RESET_TOKEN} to confirm factory reset.`, 'error');
      return;
    }
    setResetting(true);
    const ok = isDevice
      ? await actions.factoryResetDevice(FACTORY_RESET_TOKEN)
      : await actions.resetSimulator();
    setResetting(false);
    if (ok) {
      setResetOpen(false);
      setResetConfirmText('');
      notify(
        isDevice
          ? 'Device factory reset complete. Library cleared and default settings restored.'
          : 'Simulator reset to the demo library and default settings.',
        'success',
      );
    }
  };

  return (
    <div className="page page--settings">
      <header className="page-head">
        <p className="eyebrow">Device Settings</p>
        <h1>Tune the display and playback.</h1>
        <p className="page-sub">
          {isDevice
            ? `Changes are persisted to NVS on ${device.id}. Unverified hardware capabilities remain labelled honestly until M4.`
            : 'Changes apply immediately to the simulated device and persist in this browser. Hardware controls stay marked as unverified until M4.'}
        </p>
      </header>

      <div className="settings-grid">
        <div className="settings-column">
          <section className="card settings-card" aria-label="Display settings">
            <SettingsCardHead
              icon="sun"
              title="Display"
              description="Simulated brightness and screen sleep."
            />

            <div className="setting-block">
              <div className="control-row">
                <label className="setting-label" htmlFor={brightnessId}>
                  Brightness
                </label>
                <span className="control-value mono" aria-live="polite">
                  {settings.brightness}%
                </span>
              </div>
              <input
                id={brightnessId}
                type="range"
                className="range"
                min={MIN_BRIGHTNESS}
                max={MAX_BRIGHTNESS}
                step={1}
                value={settings.brightness}
                style={brightnessStyle}
                onChange={(event) =>
                  void actions.updateSettings({ brightness: Number(event.target.value) })
                }
                aria-valuetext={`${settings.brightness} percent`}
              />
              <p className="setting-desc">
                Visual simulation only. The ST7789VW backlight drive, PWM behaviour and usable
                brightness range are unverified hardware (M4).
              </p>
            </div>

            <div className="setting-block">
              <span className="setting-label" id="sleep-label">
                Sleep timeout
              </span>
              <p className="setting-desc">
                The virtual screen sleeps after this much inactivity. Slideshow advances do not reset
                the timer; a key press or display tap wakes it without navigating.
              </p>
              <SegmentedControl<SleepTimeoutSec>
                options={SLEEP_OPTIONS}
                value={settings.sleepTimeoutSec}
                onChange={(value) => void actions.updateSettings({ sleepTimeoutSec: value })}
                ariaLabel="Sleep timeout"
              />
            </div>
          </section>

          <section className="card settings-card" aria-label="Playback settings">
            <SettingsCardHead
              icon="play"
              title="Playback"
              description="Slideshow behaviour on the virtual device."
            />

            <div className="setting-row">
              <div className="setting-row__text">
                <span className="setting-label" id="slideshow-label">
                  Automatic slideshow
                </span>
                <p className="setting-desc">
                  {slideshowAvailable
                    ? `Cycles through ${pluralize(media.length, 'item')} in library order and wraps at the end.`
                    : 'Add at least two media items to enable slideshow.'}
                </p>
              </div>
              <Switch
                checked={slideshowOn}
                onChange={(checked) => void actions.updateSettings({ slideshowEnabled: checked })}
                label="Automatic slideshow"
                disabled={!slideshowAvailable}
              />
            </div>

            <div className={`setting-block${slideshowOn ? '' : ' is-disabled'}`}>
              <div className="control-row">
                <span className="setting-label" id="interval-label">
                  Slideshow interval
                </span>
                <span className="control-value mono">{settings.slideshowIntervalSec}s</span>
              </div>
              <SegmentedControl<SlideshowIntervalSec>
                options={INTERVAL_OPTIONS}
                value={settings.slideshowIntervalSec}
                onChange={(value) =>
                  void actions.updateSettings({ slideshowIntervalSec: value })
                }
                ariaLabel="Slideshow interval"
                disabled={!slideshowOn}
              />
              <p className="setting-desc">
                Manual next/previous restarts the timer. The simulator runs the slideshow while this
                page is open and the screen is awake.
              </p>
            </div>

            <div className="settings-card__note">
              <Icon name="info" size={15} />
              <p>
                Animated GIFs use their embedded loop count. Per-asset loop overrides and GIF
                optimisation are part of the M2 media engine.
              </p>
            </div>
          </section>
        </div>

        <div className="settings-column">
          <section
            className="card settings-card"
            aria-label={isDevice ? 'Device storage' : 'Simulated storage'}
          >
            <SettingsCardHead
              icon="hardDrive"
              title={isDevice ? 'Device storage' : 'Simulated storage'}
              description={
                isDevice
                  ? 'LittleFS media capacity reported by the connected VLUU device.'
                  : 'Provisional media budget for the 4 MB flash assumption.'
              }
            />

            <div className="storage-head">
              <div>
                <p className="storage-head__value">{formatMegabytes(used)}</p>
                <p className="storage-head__sub">
                  of {formatMegabytes(total)} {isDevice ? 'media budget' : 'simulated budget'}
                </p>
              </div>
              <span className="chip chip--mono">{usedPct}% used</span>
            </div>

            <div
              className="progress progress--lg"
              role="progressbar"
              aria-label={isDevice ? 'Device storage used' : 'Simulated storage used'}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={usedPct}
            >
              <span style={{ width: `${usedPct}%` }} />
            </div>

            <div className="storage-grid">
              <div className="storage-stat">
                <span className="eyebrow">Items</span>
                <span className="storage-stat__value mono">
                  {media.length} / {device.storage.maxItems}
                </span>
              </div>
              <div className="storage-stat">
                <span className="eyebrow">Free</span>
                <span className="storage-stat__value mono">{formatBytes(remaining)}</span>
              </div>
              <div className="storage-stat">
                <span className="eyebrow">Format mix</span>
                <span className="storage-stat__value mono">
                  JPG {counts.jpeg} · PNG {counts.png} · GIF {counts.gif}
                </span>
              </div>
            </div>

            <div className="settings-card__note">
              <Icon name="info" size={15} />
              <p>
                {isDevice
                  ? device.storage.fsTotalBytes
                    ? `LittleFS partition: ${formatMegabytes(device.storage.fsTotalBytes)} total (${formatBytes(device.storage.webAssetsBytes ?? 0)} Studio assets).`
                    : 'Media budget is capped against mounted LittleFS capacity.'
                  : 'Simulator policy, not a measurement. The final LittleFS budget is confirmed after the firmware binary is measured in M3.'}
              </p>
            </div>
          </section>

          <section className="card settings-card" aria-label="Device information">
            <SettingsCardHead
              icon="device"
              title="Device"
              description="Connection identity and current transport."
            />

            <dl className="kv-list">
              <div className="kv-row">
                <dt>Transport</dt>
                <dd>
                  <span>{isDevice ? 'Device AP · local HTTP' : 'Simulator · browser-local'}</span>
                  <span className="chip chip--accent chip--mono">
                    <span className="status-dot" aria-hidden="true" />
                    {isDevice ? 'Connected' : 'Simulated'}
                  </span>
                </dd>
              </div>
              <div className="kv-row">
                <dt>Hardware</dt>
                <dd>
                  <span>
                    {isDevice
                      ? caps?.gpioMapVerified
                        ? 'ESP32-S3 verified'
                        : 'ESP32-S3 (provisional pins)'
                      : 'Not connected'}
                  </span>
                  <span className="chip chip--mono">{isDevice ? 'M3' : 'M4'}</span>
                </dd>
              </div>
              <div className="kv-row">
                <dt>{isDevice ? 'AP SSID' : 'Virtual AP name'}</dt>
                <dd className="mono">{device.ssid}</dd>
              </div>
              <div className="kv-row">
                <dt>Target address</dt>
                <dd className="mono">{device.targetAddress}</dd>
              </div>
              <div className="kv-row">
                <dt>Firmware</dt>
                <dd className="mono">
                  {isDevice ? `v${device.firmwareVersion}` : `${device.firmwareVersion} · not flashed`}
                </dd>
              </div>
              {isDevice && (
                <>
                  <div className="kv-row">
                    <dt>Backlight PWM</dt>
                    <dd>{caps?.backlightPwmVerified ? 'Verified' : 'Unverified (gated until M4)'}</dd>
                  </div>
                  <div className="kv-row">
                    <dt>Battery monitor</dt>
                    <dd>Not reported (unverified)</dd>
                  </div>
                </>
              )}
            </dl>

            <div className="settings-card__note">
              <Icon name="wifi" size={15} />
              <p>
                {isDevice
                  ? 'Local WPA2 AP has no internet routing. Hold Button 2 on VLUU to turn Wi-Fi off and conserve battery when finished.'
                  : 'Real-device Wi-Fi transport is reserved for M3. On hardware, the AP will be off by default and enabled only for a bounded Studio session. Nothing on this page talks to hardware.'}
              </p>
            </div>
          </section>

          <section
            className="card settings-card settings-card--danger"
            aria-label={isDevice ? 'Factory reset' : 'Simulator data'}
          >
            <SettingsCardHead
              icon="refresh"
              title={isDevice ? 'Factory reset' : 'Simulator data'}
              description={
                isDevice
                  ? 'Erase stored media on LittleFS and reset NVS settings.'
                  : 'Restore the demo library and default settings.'
              }
            />
            <p className="setting-desc">
              {isDevice
                ? `Factory reset permanently deletes all media stored on ${device.id} and restores default display and playback settings. Explicit confirmation is required.`
                : 'Reset removes uploaded media, edits, playback order, selection and settings stored in this browser, then restores the five original demo items. Your files on disk are never touched.'}
            </p>
            <button
              type="button"
              className="btn btn--danger btn--block"
              onClick={() => {
                setResetConfirmText('');
                setResetOpen(true);
              }}
            >
              <Icon name="refresh" size={16} />
              {isDevice ? 'Factory reset device' : 'Reset simulator'}
            </button>
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={resetOpen}
        title={isDevice ? 'Factory reset VLUU device?' : 'Reset simulator data?'}
        description={
          isDevice ? (
            <>
              <p>
                This permanently erases all media files from LittleFS and resets NVS settings on{' '}
                <strong>{device.id}</strong>.
              </p>
              <p>
                Type <code className="mono">{FACTORY_RESET_TOKEN}</code> below to confirm:
              </p>
              <input
                type="text"
                className="input input--sm"
                value={resetConfirmText}
                onChange={(event) => setResetConfirmText(event.target.value)}
                placeholder={FACTORY_RESET_TOKEN}
                aria-label="Factory reset confirmation token"
                autoComplete="off"
                spellCheck={false}
              />
            </>
          ) : (
            <>
              <p>
                This clears the simulator library, edits, playback order, selection and settings stored
                in this browser, then restores the five demo items and default settings.
              </p>
              <p>This can&apos;t be undone.</p>
            </>
          )
        }
        confirmLabel={isDevice ? 'Factory reset' : 'Reset simulator'}
        tone="danger"
        icon="refresh"
        busy={resetting}
        onClose={() => {
          if (!resetting) {
            setResetOpen(false);
            setResetConfirmText('');
          }
        }}
        onConfirm={() => void handleReset()}
      />
    </div>
  );
}
